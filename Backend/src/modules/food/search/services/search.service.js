import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { FoodItem } from '../../admin/models/food.model.js';
import { FoodCategory } from '../../admin/models/category.model.js';
import { FoodZone } from '../../admin/models/zone.model.js';
import mongoose from 'mongoose';
import { getRoadDistancesFromOrigin } from '../../../../services/roadDistance.service.js';
import { fuzzyMatches } from '../utils/fuzzy.js';

const zoneToPolygon = (zoneDoc) => {
    const coords = Array.isArray(zoneDoc?.coordinates) ? zoneDoc.coordinates : [];
    if (coords.length < 3) return null;

    const ring = coords
        .map((coord) => [Number(coord.longitude), Number(coord.latitude)])
        .filter((pair) => pair.every((value) => Number.isFinite(value)));

    if (ring.length < 3) return null;

    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push(first);
    }

    return { type: 'Polygon', coordinates: [ring] };
};

const buildZoneRestaurantConstraint = async (zoneIdRaw) => {
    const trimmedZoneId = String(zoneIdRaw || '').trim();
    if (!trimmedZoneId || !mongoose.Types.ObjectId.isValid(trimmedZoneId)) {
        return null;
    }

    const zoneObjectId = new mongoose.Types.ObjectId(trimmedZoneId);

    // A restaurant with an explicit zoneId belongs to exactly that zone — it must
    // never match via geo-polygon fallback too, or neighbouring zones whose
    // boundaries overlap (or legacy oversized radius-drawn polygons) leak each
    // other's restaurants into the wrong zone's results.
    const zoneClauses = [{ zoneId: zoneObjectId }];
    const zoneDoc = await FoodZone.findOne({ _id: trimmedZoneId, isActive: true }).lean();
    const polygon = zoneToPolygon(zoneDoc);
    if (polygon) {
        // Geo fallback only for restaurants that have no zoneId assigned yet.
        zoneClauses.push({
            zoneId: null, // matches both a missing field and an explicit null
            location: { $geoWithin: { $geometry: polygon } },
        });
    }

    return { $or: zoneClauses };
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Cap on dishes returned for a category tap.
const CATEGORY_ITEMS_MAX = 300;

// Light in-memory copy of approved dish names for the typo-tolerant fallback; a few hundred rows.
const DISH_INDEX_TTL_MS = 5 * 60 * 1000;
const DISH_INDEX_MAX = 20000;
let dishIndex = { at: 0, rows: [] };

const getDishIndex = async () => {
    if (Date.now() - dishIndex.at < DISH_INDEX_TTL_MS && dishIndex.rows.length) return dishIndex.rows;
    const rows = await FoodItem.find({ approvalStatus: 'approved' })
        .select('name restaurantId image foodType')
        .limit(DISH_INDEX_MAX)
        .lean();
    dishIndex = { at: Date.now(), rows };
    return rows;
};

/**
 * Runs only when the exact search found nothing: matches spelling mistakes and plurals
 * ("waffles", "waffele" -> Waffle) against restaurant names, cuisines and dish names.
 */
const fuzzyFill = async ({ term, restaurantFilter, isVeg, limit, restaurantDetailsMap }) => {
    const candidates = await FoodRestaurant.find(restaurantFilter).select('restaurantName cuisines').lean();
    const matchedRestaurantIds = new Set(
        candidates
            .filter((r) => fuzzyMatches(term, r.restaurantName) || (r.cuisines || []).some((c) => fuzzyMatches(term, c)))
            .map((r) => String(r._id))
    );
    const allowedIds = new Set(candidates.map((r) => String(r._id)));

    const dishes = (await getDishIndex()).filter(
        (f) => allowedIds.has(String(f.restaurantId)) && (isVeg !== 'true' || f.foodType === 'Veg') && fuzzyMatches(term, f.name)
    );
    const dishByRestaurant = new Map();
    dishes.forEach((f) => {
        const key = String(f.restaurantId);
        if (!dishByRestaurant.has(key)) dishByRestaurant.set(key, f);
    });

    const wantedIds = [...new Set([...matchedRestaurantIds, ...dishByRestaurant.keys()])].slice(0, limit * 2);
    if (wantedIds.length === 0) return;

    const docs = await FoodRestaurant.find({
        ...restaurantFilter,
        _id: { $in: wantedIds.map((id) => new mongoose.Types.ObjectId(id)) },
    }).lean();

    docs.forEach((r) => {
        const id = String(r._id);
        const dish = dishByRestaurant.get(id);
        if (matchedRestaurantIds.has(id) || !dish) {
            restaurantDetailsMap.set(id, { ...r, matchType: 'restaurant' });
        } else {
            restaurantDetailsMap.set(id, {
                ...r,
                matchType: 'food',
                matchedDish: dish.name,
                matchedDishImage: dish.image,
                matchedDishId: dish._id,
            });
        }
    });
};

/**
 * Unified Search Service
 * Searches for restaurants by name and also searches for food items, 
 * returning matched restaurants with potential dish highlights.
 */
export const searchUnified = async (query = {}, options = {}) => {
    const { 
        q, 
        lat, 
        lng, 
        radiusKm = 20, 
        categoryId, 
        minRating, 
        maxDeliveryTime, 
        isVeg,
        page = 1,
        limit = 20,
        zoneId
    } = query;

    const skip = (page - 1) * limit;
    const term = String(q || '').trim();
    const regex = term ? new RegExp(escapeRegex(term), 'i') : null;

    // 1. Initial Filter
    const restaurantFilter = { 
        isDeleted: { $ne: true }, 
        accountStatus: { $ne: 'deleted' },
        status: 'approved',
        isListed: { $ne: false }
    };
    
    console.log(`[Search-Service] Querying with term: "${term}", categoryId: "${categoryId}", zoneId: "${zoneId}"`);

    const zoneConstraint = await buildZoneRestaurantConstraint(zoneId);
    if (zoneConstraint) {
        restaurantFilter.$and = [...(restaurantFilter.$and || []), zoneConstraint];
    }

    if (isVeg === 'true') {
        restaurantFilter.pureVegRestaurant = true;
    }

    if (minRating) {
        restaurantFilter.rating = { $gte: parseFloat(minRating) };
    }

    if (maxDeliveryTime) {
        restaurantFilter.estimatedDeliveryTimeMinutes = { $lte: parseInt(maxDeliveryTime) };
    }
    
    console.log(`[Search-Service] Final Restaurant Filter:`, JSON.stringify(restaurantFilter));

    let restaurantIds = new Set();
    let restaurantDetailsMap = new Map();

    // 2. Handle Category Filtering (Restaurants don't have categoryId, FoodItems do)
    let catFoodItems = null;
    if (categoryId && mongoose.Types.ObjectId.isValid(categoryId)) {
        const catObjectId = new mongoose.Types.ObjectId(categoryId);
        // Some items only carry the category name (restaurant-created copies), so match on that too.
        const category = await FoodCategory.findById(catObjectId).select('name').lean();
        const categoryMatch = [{ categoryId: catObjectId }];
        if (category?.name) {
            categoryMatch.push({ categoryName: new RegExp(`^${escapeRegex(category.name.trim())}$`, 'i') });
        }

        const itemFilter = { approvalStatus: 'approved', isAvailable: { $ne: false }, $or: categoryMatch };
        if (isVeg === 'true') itemFilter.foodType = 'Veg';

        catFoodItems = await FoodItem.find(itemFilter)
            .select('name description price originalPrice image images foodType restaurantId')
            .limit(CATEGORY_ITEMS_MAX)
            .lean();

        const catRestaurantIds = [...new Set(catFoodItems.map(f => f.restaurantId.toString()))];
        if (catRestaurantIds.length > 0) {
            restaurantFilter._id = { $in: catRestaurantIds.map(id => new mongoose.Types.ObjectId(id)) };
        } else {
            // No food items in this category -> No restaurants
            return {
                success: true,
                data: { restaurants: [], items: [], total: 0, page: parseInt(page), limit: parseInt(limit) }
            };
        }
    }

    // 3. Search Matching
    if (regex) {
        // A. Search by Restaurant Name / Cuisine
        const matchedRestaurants = await FoodRestaurant.find({
            ...restaurantFilter,
            $or: [
                { restaurantName: { $regex: regex } },
                { cuisines: { $regex: regex } }
            ]
        }).limit(limit * 2).lean();

        matchedRestaurants.forEach(r => {
            restaurantIds.add(r._id.toString());
            restaurantDetailsMap.set(r._id.toString(), { ...r, matchType: 'restaurant' });
        });

        // B. Search by Food Item Name
        const foodFilters = { approvalStatus: 'approved' };
        if (isVeg === 'true') foodFilters.foodType = 'Veg';
        
        const matchedFoods = await FoodItem.find({
            ...foodFilters,
            name: { $regex: regex }
        }).limit(limit * 2).lean();

        const foodRestaurantIds = matchedFoods.map(f => f.restaurantId.toString());
        
        if (foodRestaurantIds.length > 0) {
            const unmatchedIds = foodRestaurantIds.filter(id => !restaurantIds.has(id));
            if (unmatchedIds.length > 0) {
                const rsForFoods = await FoodRestaurant.find({
                    ...restaurantFilter,
                    _id: { $in: unmatchedIds.map(id => new mongoose.Types.ObjectId(id)) }
                }).lean();

                rsForFoods.forEach(r => {
                    restaurantIds.add(r._id.toString());
                    restaurantDetailsMap.set(r._id.toString(), { 
                        ...r, 
                        matchType: 'food',
                        matchedDish: matchedFoods.find(f => f.restaurantId.toString() === r._id.toString())?.name,
                        matchedDishImage: matchedFoods.find(f => f.restaurantId.toString() === r._id.toString())?.image,
                        matchedDishId: matchedFoods.find(f => f.restaurantId.toString() === r._id.toString())?._id
                    });
                });
            }
        }

        // Nothing matched exactly -> forgive spelling mistakes and plurals.
        if (restaurantDetailsMap.size === 0 && term.length >= 3) {
            await fuzzyFill({ term, restaurantFilter, isVeg, limit, restaurantDetailsMap });
            restaurantDetailsMap.forEach((_, id) => restaurantIds.add(id));
        }
    } else {
        // No search text -> List all restaurants matching filters (category/zone)
        const allMatching = await FoodRestaurant.find(restaurantFilter)
            .sort({ rating: -1, createdAt: -1 })
            .limit(limit * 2)
            .lean();
            
        allMatching.forEach(r => {
            restaurantIds.add(r._id.toString());
            restaurantDetailsMap.set(r._id.toString(), r);
        });
    }

    // 4. Final Result Formatting
    let results = Array.from(restaurantDetailsMap.values());

    // Road-distance sorting when lat/lng are provided
    if (lat && lng && results.length > 0) {
        const userLat = Number(lat);
        const userLng = Number(lng);
        const entries = results
            .map((res, index) => {
                if (!res.location || res.location.latitude == null || res.location.longitude == null) {
                    return { index, missing: true };
                }
                return {
                    index,
                    lat: Number(res.location.latitude),
                    lng: Number(res.location.longitude),
                };
            });

        const validEntries = entries.filter((entry) => !entry.missing && Number.isFinite(entry.lat) && Number.isFinite(entry.lng));
        const distances = validEntries.length
            ? await getRoadDistancesFromOrigin(
                { lat: userLat, lng: userLng },
                validEntries.map((entry) => ({ lat: entry.lat, lng: entry.lng })),
            )
            : [];

        validEntries.forEach((entry, i) => {
            const distanceKm = distances[i]?.distanceKm;
            results[entry.index].distanceScore = Number.isFinite(distanceKm) ? distanceKm : 999;
            results[entry.index].distanceInKm = Number.isFinite(distanceKm) ? distanceKm : null;
        });

        entries
            .filter((entry) => entry.missing)
            .forEach((entry) => {
                results[entry.index].distanceScore = 999;
            });

        results.sort((a, b) => (a.distanceScore || 999) - (b.distanceScore || 999));
    }

    // Category tap: every dish of that category from restaurants that pass the zone/listing filters.
    let items;
    if (catFoodItems) {
        const allowedRestaurants = await FoodRestaurant.find(restaurantFilter)
            .select('restaurantName profileImage rating estimatedDeliveryTime')
            .lean();
        const restaurantById = new Map(allowedRestaurants.map((r) => [String(r._id), r]));
        // Nearest restaurants first, when the result list was distance-sorted.
        const rank = new Map(results.map((r, i) => [String(r._id), i]));

        items = catFoodItems
            .filter((f) => {
                const r = restaurantById.get(String(f.restaurantId));
                if (!r) return false;
                return !regex || regex.test(f.name) || regex.test(r.restaurantName || '');
            })
            .sort((a, b) => (rank.get(String(a.restaurantId)) ?? 1e9) - (rank.get(String(b.restaurantId)) ?? 1e9))
            .map((f) => {
                const r = restaurantById.get(String(f.restaurantId));
                return {
                    ...f,
                    restaurant: {
                        _id: r._id,
                        restaurantName: r.restaurantName,
                        profileImage: r.profileImage,
                        rating: r.rating,
                        estimatedDeliveryTime: r.estimatedDeliveryTime,
                    },
                };
            });
    }

    const finalResult = {
        success: true,
        data: {
            restaurants: results.slice(skip, skip + limit),
            ...(items ? { items } : {}),
            total: results.length,
            page: parseInt(page),
            limit: parseInt(limit),
            zoneFiltered: !!(zoneId && mongoose.Types.ObjectId.isValid(zoneId))
        }
    };

    return finalResult;
};

/**
 * Fetch Admin-only categories
 */
export const getAdminCategories = async (query = {}) => {
    const filter = {
        isActive: true,
        isApproved: true,
        $and: [
            {
                $or: [
                    { restaurantId: { $exists: false } },
                    { restaurantId: null },
                    { restaurantId: { $eq: undefined } }
                ]
            }
        ]
    };

    if (query.zoneId && mongoose.Types.ObjectId.isValid(query.zoneId)) {
        filter.$and.push({
            $or: [
                { zoneId: new mongoose.Types.ObjectId(query.zoneId) },
                { zoneId: { $exists: false } },
                { zoneId: null }
            ]
        });
    }

    const categories = await FoodCategory.find(filter).sort({ sortOrder: 1, name: 1 }).lean();
    return categories;
};
