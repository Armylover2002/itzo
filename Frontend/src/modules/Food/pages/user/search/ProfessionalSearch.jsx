import { useState, useMemo, useRef, useEffect, useCallback } from "react"
import { useSearchParams, Link, useNavigate, useLocation as useRouterLocation } from "react-router-dom"
import { 
  ArrowLeft, Star, Clock, Search, SlidersHorizontal, 
  ChevronDown, Bookmark, BadgePercent, Mic, Grid2x2,
  X, Utensils, Store, Loader2, History
} from "lucide-react"
import { Card, CardContent } from "@food/components/ui/card"
import { Button } from "@food/components/ui/button"
import { Input } from "@food/components/ui/input"
import { useLocation as useGeoLocation } from "@food/hooks/useLocation"
import { useZone } from "@food/hooks/useZone"
import { searchAPI } from "@/services/api"
import OutOfZoneScreen from "@food/components/user/OutOfZoneScreen"
import { motion, AnimatePresence } from "framer-motion"
import { useVoiceSearch } from "@food/hooks/useVoiceSearch"

// Helper to resolve media URLs consistently
const getMediaUrl = (url) => {
  if (!url || typeof url !== 'string') return null;
  if (url.startsWith('http')) return url;
  
  // Use VITE_API_BASE_URL to derive the backend origin
  const apiBase = import.meta.env.VITE_API_BASE_URL || "http://localhost:5000/api/v1";
  const origin = apiBase.split('/api/v1')[0];
  
  return `${origin}${url.startsWith('/') ? url : '/' + url}`;
};

// Debounce hook for real-time search
function useDebounce(value, delay) {
  const [debouncedValue, setDebouncedValue] = useState(value)
  useEffect(() => {
    const handler = setTimeout(() => setDebouncedValue(value), delay)
    return () => clearTimeout(handler)
  }, [value, delay])
  return debouncedValue
}

const SEARCH_HISTORY_KEY = "professional_search_history_v1"

export default function ProfessionalSearch() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useRouterLocation()
  const navigate = useNavigate()
  const { location: userCoords } = useGeoLocation()
  const { zoneId, isOutOfService } = useZone(userCoords)

  // URL se query sync - jab bhi URL change ho, query update ho
  const urlQuery = searchParams.get("q") || location.state?.query || ""
  const [query, setQuery] = useState(urlQuery)
  // An emptied box must apply at once; waiting out the debounce let the stale text be written
  // back to the URL (and from there into the input), so the clear button appeared to do nothing.
  const debouncedRaw = useDebounce(query, 400)
  const debouncedQuery = query ? debouncedRaw : ""
  const inputRef = useRef(null)
  // Last q we put in the URL ourselves, so the URL -> input sync below ignores our own writes.
  const lastWrittenQueryRef = useRef(urlQuery)
  
  const [results, setResults] = useState({ restaurants: [], dishes: [], items: [] })
  const [loading, setLoading] = useState(false)
  const [categories, setCategories] = useState([])
  const [selectedCategoryId, setSelectedCategoryId] = useState(searchParams.get("cat") || null)
  const [history, setHistory] = useState([])
  // Zone detection fires a second search; only the latest request may write results.
  const searchSeqRef = useRef(0)

  // A category link from the search overlay (or browser back/forward) changes only the URL.
  const urlCategoryId = searchParams.get("cat") || null
  useEffect(() => {
    setSelectedCategoryId(urlCategoryId)
  }, [urlCategoryId])

  // URL query change hone par query state sync karein
  useEffect(() => {
    const currentUrlQuery = searchParams.get("q") || ""
    if (currentUrlQuery === lastWrittenQueryRef.current) return
    if (currentUrlQuery && currentUrlQuery !== query) {
      lastWrittenQueryRef.current = currentUrlQuery
      setQuery(currentUrlQuery)
    }
  }, [searchParams])

  // Load search history
  useEffect(() => {
    const savedHistory = localStorage.getItem(SEARCH_HISTORY_KEY)
    if (savedHistory) setHistory(JSON.parse(savedHistory))
  }, [])

  // Refetch once the zone is known so zone-specific categories show up.
  useEffect(() => {
    let cancelled = false
    searchAPI.getAdminCategories(zoneId ? { zoneId } : {})
      .then((res) => {
        if (!cancelled && res.data?.success) setCategories(res.data.data.categories || [])
      })
      .catch((err) => console.error("Failed to fetch categories", err))
    return () => { cancelled = true }
  }, [zoneId])

  const addToHistory = (term) => {
    const newHistory = [term, ...history.filter(h => h !== term)].slice(0, 5)
    setHistory(newHistory)
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(newHistory))
  }

  const performSearch = useCallback(async (searchTerm, catId) => {
    const seq = ++searchSeqRef.current
    if (!searchTerm && !catId) {
      setResults({ restaurants: [], dishes: [], items: [] })
      setLoading(false)
      return
    }

    setLoading(true)
    try {
      const res = await searchAPI.unifiedSearch({
        q: searchTerm,
        categoryId: catId,
        lat: userCoords?.latitude,
        lng: userCoords?.longitude,
        zoneId,
        limit: catId ? 50 : 20
      })
      if (seq !== searchSeqRef.current) return

      if (res.data?.success) {
        // Grouping results into Restaurants and potential Dishes
        const all = res.data.data.restaurants || []
        setResults({
          restaurants: all.filter(r => r.matchType === 'restaurant' || !r.matchType),
          dishes: all.filter(r => r.matchType === 'food'),
          items: res.data.data.items || []
        })
      } else {
        setResults({ restaurants: [], dishes: [], items: [] })
      }
    } catch (err) {
      if (seq !== searchSeqRef.current) return
      console.error("Search failed", err)
      setResults({ restaurants: [], dishes: [], items: [] })
    } finally {
      if (seq === searchSeqRef.current) setLoading(false)
    }
  }, [userCoords?.latitude, userCoords?.longitude, zoneId])

  useEffect(() => {
    performSearch(debouncedQuery, selectedCategoryId)
    if (debouncedQuery) {
        lastWrittenQueryRef.current = debouncedQuery
        setSearchParams({ q: debouncedQuery, ...(selectedCategoryId ? { cat: selectedCategoryId } : {}) }, { replace: true })
    }
  }, [debouncedQuery, selectedCategoryId, performSearch, setSearchParams])

  const { isListening, start: startVoice } = useVoiceSearch((transcript) => {
    setQuery(transcript)
    addToHistory(transcript)
  })

  const handleVoiceSearch = () => {
    // No speech API (app shell): fall back to the keyboard so its mic can be used.
    if (!startVoice()) inputRef.current?.focus()
  }

  const handleClear = () => {
    lastWrittenQueryRef.current = ""
    setQuery("")
    setSelectedCategoryId(null)
    // Also drops location.state.query, which would otherwise bring the old text back on reload.
    navigate(location.pathname, { replace: true, state: null })
    setResults({ restaurants: [], dishes: [], items: [] })
    inputRef.current?.focus()
  }

  const handleCategoryClick = (id) => {
    const newCat = selectedCategoryId === id ? null : id
    setSelectedCategoryId(newCat)
    // The category grid is long; bring the results into view instead of leaving the user staring at it.
    window.scrollTo({ top: 0, behavior: "smooth" })
    if (newCat) {
        setSearchParams({ ...Object.fromEntries(searchParams), cat: newCat })
    } else {
        const p = Object.fromEntries(searchParams)
        delete p.cat
        setSearchParams(p)
    }
  }

  if (isOutOfService) {
    return <OutOfZoneScreen />
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-zinc-950">
      {/* Header */}
      <div className="sticky top-0 z-50 bg-white dark:bg-zinc-900 border-b border-slate-200 dark:border-zinc-800 px-4 py-3">
        <div className="max-w-3xl mx-auto flex items-center gap-3">
          <button onClick={() => navigate(-1)} className="p-2 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-full transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </button>
          
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <Input 
              ref={inputRef}
              autoFocus
              placeholder="Search for restaurants or dishes..." 
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-10 pr-10 h-11 bg-slate-100 dark:bg-zinc-800 border-none focus:ring-2 focus:ring-[#FB4F01] rounded-xl"
            />
            {query && (
              <button onClick={handleClear} className="absolute right-10 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600">
                <X className="w-4 h-4" />
              </button>
            )}
            <button 
              type="button"
              aria-label="Voice search"
              onClick={handleVoiceSearch}
              className={`absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full transition-all ${isListening ? 'text-[#FB4F01] scale-125 animate-pulse' : 'text-slate-400'}`}
            >
              <Mic className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-3xl mx-auto p-4">
        {/* Categories (Admin only) */}
        {selectedCategoryId && (
          <div className="mb-4 flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleCategoryClick(selectedCategoryId)}
              className="inline-flex items-center gap-2 rounded-full bg-[#FB4F01]/10 border border-[#FB4F01]/30 px-3 py-1.5 text-sm font-semibold text-[#C83C00]"
            >
              {categories.find((c) => c._id === selectedCategoryId)?.name || "Category"}
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {!query && !loading && !selectedCategoryId && (
          <div className="mb-8">
            <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-4 px-1">Top Categories</h3>
            <div className="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 gap-4">
              {categories.map((cat) => (
                <button 
                  key={cat._id} 
                  type="button"
                  onClick={() => handleCategoryClick(cat._id)}
                  className={`flex flex-col items-center group transition-all ${selectedCategoryId === cat._id ? 'scale-110' : ''}`}
                >
                  <div className={`w-14 h-14 rounded-2xl mb-2 flex items-center justify-center overflow-hidden border-2 transition-all ${selectedCategoryId === cat._id ? 'border-[#FB4F01] shadow-lg shadow-[#FB4F01]/10' : 'border-transparent bg-white dark:bg-zinc-900'}`}>
                    {cat.image ? (
                      <img 
                        src={getMediaUrl(cat.image)} 
                        alt={cat.name} 
                        className="w-full h-full object-cover group-hover:scale-110 transition-transform" 
                      />
                    ) : (
                      <Utensils className="w-6 h-6 text-slate-300" />
                    )}
                  </div>
                  <span className={`text-[11px] font-medium text-center line-clamp-1 ${selectedCategoryId === cat._id ? 'text-[#C83C00]' : 'text-slate-600 dark:text-slate-400'}`}>
                    {cat.name}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Loading Spinner */}
        <AnimatePresence>
          {loading && (
            <motion.div 
               initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
               className="flex flex-col items-center justify-center py-20"
            >
              <Loader2 className="w-8 h-8 text-[#FB4F01] animate-spin mb-3" />
              <p className="text-slate-400 text-sm">Finding the best for you...</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Recent History */}
        {!query && !loading && history.length > 0 && (
          <div className="mb-8">
             <h3 className="text-sm font-semibold text-slate-500 uppercase tracking-wider mb-2 px-1">Recently Searched</h3>
             <div className="flex flex-wrap gap-2">
                {history.map((term, i) => (
                  <button 
                    key={i} 
                    onClick={() => setQuery(term)}
                    className="flex items-center gap-2 px-3 py-1.5 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 rounded-full text-sm text-slate-600 dark:text-zinc-400 hover:bg-slate-50 transition-colors"
                  >
                    <History className="w-3 h-3" />
                    {term}
                  </button>
                ))}
             </div>
          </div>
        )}

        {/* Search Results */}
        {!loading && (query || selectedCategoryId) && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
            
            {/* Category Items Section */}
            {selectedCategoryId && results.items.length > 0 && (
              <section>
                <div className="flex items-center gap-2 mb-4">
                   <div className="w-1 h-5 bg-[#FB4F01] rounded-full" />
                   <h2 className="text-lg font-bold dark:text-white">
                     {categories.find((c) => c._id === selectedCategoryId)?.name || "Items"} ({results.items.length})
                   </h2>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {results.items.map((item) => {
                    const itemImage = getMediaUrl(item.image || (Array.isArray(item.images) && item.images[0]))
                    return (
                      <Link
                        key={item._id}
                        to={`/food/user/restaurants/${item.restaurant?._id || item.restaurantId}?dish=${item._id}`}
                        className="flex flex-col bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm border border-slate-100 dark:border-zinc-800 hover:shadow-md transition-shadow group"
                      >
                        <div className="relative aspect-square bg-slate-100 dark:bg-zinc-800 overflow-hidden">
                          {itemImage ? (
                            <img
                              src={itemImage}
                              alt={item.name}
                              loading="lazy"
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                              onError={(e) => (e.target.src = "/placeholder-dish.jpg")}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center">
                              <Utensils className="w-8 h-8 text-slate-300" />
                            </div>
                          )}
                          <div className={`absolute top-2 left-2 w-4 h-4 border bg-white rounded-sm p-0.5 ${item.foodType === 'Veg' ? 'border-green-600' : 'border-red-600'}`}>
                            <div className={`w-full h-full rounded-full ${item.foodType === 'Veg' ? 'bg-green-600' : 'bg-red-600'}`} />
                          </div>
                        </div>
                        <div className="p-2.5 flex-1 flex flex-col">
                          <h3 className="text-sm font-semibold text-slate-900 dark:text-white line-clamp-2">{item.name}</h3>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-1 mt-0.5">
                            {item.restaurant?.restaurantName}
                          </p>
                          <div className="mt-auto pt-1.5 flex items-center gap-1.5">
                            <span className="text-sm font-bold text-slate-900 dark:text-white">₹{item.price}</span>
                            {item.originalPrice > item.price && (
                              <span className="text-[11px] text-slate-400 line-through">₹{item.originalPrice}</span>
                            )}
                          </div>
                        </div>
                      </Link>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Dish Results Section */}
            {results.dishes.length > 0 && (
              <section>
                <div className="flex items-center gap-2 mb-4">
                   <div className="w-1 h-5 bg-[#FB4F01] rounded-full" />
                   <h2 className="text-lg font-bold dark:text-white">Dishes from restaurants</h2>
                </div>
                <div className="grid gap-4">
                  {results.dishes.map((r) => (
                    <Link to={`/food/user/restaurants/${r.slug || r._id}${r.matchedDishId ? `?dish=${r.matchedDishId}${query ? `&q=${encodeURIComponent(query)}` : ''}` : ''}`} key={r._id} className="flex gap-4 p-3 bg-white dark:bg-zinc-900 rounded-2xl shadow-sm border border-slate-100 dark:border-zinc-800 hover:shadow-md transition-shadow group">
                       <div className="w-24 h-24 rounded-xl overflow-hidden bg-slate-100 flex-shrink-0 relative">
                           <img 
                            src={getMediaUrl(r.matchedDishImage || r.profileImage || (Array.isArray(r.coverImages) && r.coverImages[0]) || r.image || (Array.isArray(r.images) && r.images[0]))} 
                            className="w-full h-full object-cover group-hover:scale-110 transition-transform"
                            onError={(e) => (e.target.src = "/placeholder-dish.jpg")}
                          />
                          {r.pureVegRestaurant && (
                            <div className="absolute top-1 left-1 w-4 h-4 border border-green-600 p-[1px] bg-white rounded-sm">
                               <div className="w-full h-full bg-green-600 rounded-full" />
                            </div>
                          )}
                       </div>
                       <div className="flex-1 min-w-0 flex flex-col justify-center">
                          <div className="text-[#FB4F01] text-[10px] font-bold uppercase tracking-wider mb-1">
                             Matched: {r.matchedDish || query}
                          </div>
                          <h3 className="font-bold text-slate-900 dark:text-white line-clamp-1">{r.restaurantName || r.name}</h3>
                          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-zinc-400 mt-1">
                             <div className="flex items-center gap-1">
                                <Star className="w-3 h-3 text-[#FB4F01] fill-[#FB4F01]" />
                                <span className="font-semibold text-slate-700 dark:text-white">{r.rating || "New"}</span>
                             </div>
                             <span>•</span>
                             <span>{r.estimatedDeliveryTime || "30-40 mins"}</span>
                             <span>•</span>
                             <span className="line-clamp-1">{r.cuisines?.slice(0, 2).join(", ")}</span>
                          </div>
                       </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {/* Restaurant Results Section */}
            {results.restaurants.length > 0 && (
              <section>
                <div className="flex items-center gap-2 mb-4">
                   <div className="w-1 h-5 bg-[#FB4F01] rounded-full" />
                   <h2 className="text-lg font-bold dark:text-white">Restaurants</h2>
                </div>
                <div className="grid gap-6">
                  {results.restaurants.map((r) => (
                    <Link to={`/food/user/restaurants/${r.restaurantId || r._id}`} key={r._id} className="block group">
                      <div className="relative rounded-3xl overflow-hidden aspect-[16/9] mb-3 bg-slate-200">
                         <img 
                          src={getMediaUrl((Array.isArray(r.coverImages) && r.coverImages[0]) || r.profileImage || r.image || (Array.isArray(r.images) && r.images[0]))} 
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                          onError={(e) => (e.target.src = "/placeholder-restaurant.jpg")}
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent" />
                        <div className="absolute bottom-4 left-4 right-4 flex justify-between items-end">
                           <div>
                              <h3 className="text-xl font-bold text-white mb-1">{r.restaurantName || r.name}</h3>
                              <p className="text-white/80 text-xs line-clamp-1">{r.cuisines?.join(", ")}</p>
                           </div>
                           <div className="bg-white/20 backdrop-blur-md border border-white/30 px-2 py-1 rounded-lg flex items-center gap-1">
                              <Star className="w-3 h-3 text-white fill-white" />
                              <span className="text-white text-xs font-bold">{r.rating || "4.0"}</span>
                           </div>
                        </div>
                        {r.offer && (
                           <div className="absolute top-4 left-0 bg-[#FB4F01] text-white text-[10px] font-bold px-3 py-1.5 rounded-r-lg shadow-lg flex items-center gap-1 tracking-tighter">
                              <BadgePercent className="w-3 h-3" />
                              {r.offer.toUpperCase()}
                           </div>
                        )}
                      </div>
                      <div className="flex items-center justify-between px-1">
                         <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
                            <div className="flex items-center gap-1">
                               <Clock className="w-3 h-3" />
                               {r.estimatedDeliveryTime || "30 mins"}
                            </div>
                            <span>•</span>
                            <span>{r.location?.area || "Nearby"}</span>
                         </div>
                         <div className="text-[10px] font-bold text-[#FB4F01] bg-[#fff5f5] dark:bg-[#FB4F01]/10 px-2 py-0.5 rounded-full uppercase tracking-wider">
                            Top Pick
                         </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {/* Empty State */}
            {!loading && results.restaurants.length === 0 && results.dishes.length === 0 && results.items.length === 0 && (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                 <div className="w-20 h-20 bg-slate-100 dark:bg-zinc-900 rounded-full flex items-center justify-center mb-4">
                    <Search className="w-8 h-8 text-slate-300" />
                 </div>
                 <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-2">We couldn't find any results</h2>
                 <p className="text-slate-500 text-sm max-w-xs">Maybe try searching for something else or check your spelling</p>
                 <Button variant="outline" onClick={handleClear} className="mt-6 rounded-xl border-[#FB4F01] text-[#FB4F01] hover:bg-[#fff5f5]">
                    Clear all filters
                 </Button>
              </div>
            )}

          </div>
        )}
      </div>
    </div>
  )
}
