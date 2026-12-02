/**
 * Regression guard for the OLD single-location restaurant flow after the
 * hub/outlet switching work. Picks real standalone restaurants (no
 * parentRestaurantId, no outlets of their own) and checks that nothing about
 * their behaviour widened or narrowed.
 *
 * READ-ONLY: creates, updates and deletes nothing.
 */
import mongoose from "mongoose";
import { connectDB, disconnectDB } from "../src/config/db.js";
import { FoodOrder } from "../src/modules/food/orders/models/order.model.js";
import { FoodRestaurant } from "../src/modules/food/restaurant/models/restaurant.model.js";
import {
  getHubScope,
  resolveScopeIds,
  assertCanActAsOutlet,
} from "../src/modules/food/restaurant/services/hubAccess.service.js";
import { resolveNearestOutlet, switchToOutletSession } from "../src/modules/food/restaurant/services/hub.service.js";
import {
  listOrdersRestaurant,
  getOrderById,
  updateOrderStatusRestaurant,
} from "../src/modules/food/orders/services/order.service.js";

let pass = 0;
let fail = 0;
const ok = (n, e = "") => { pass += 1; console.log(`  PASS  ${n}${e ? " -- " + e : ""}`); };
const bad = (n, d) => { fail += 1; console.log(`  FAIL  ${n} -- ${d}`); };
const section = (t) => console.log(`\n=== ${t} ===`);

const expectThrow = async (name, fn, matcher) => {
  try {
    await fn();
    bad(name, "expected a rejection but the call succeeded");
  } catch (err) {
    const msg = String(err?.message || err);
    if (!matcher || matcher.test(msg)) ok(name, msg);
    else bad(name, `rejected with unexpected message: ${msg}`);
  }
};

const run = async () => {
  await connectDB();
  try {
    section("Pick real standalone restaurants (old flow)");
    // A hub is any restaurant that actually has outlets; everything else is the
    // plain single-location case the app had before this feature existed.
    const hubIds = (await FoodRestaurant.distinct("parentRestaurantId", {
      parentRestaurantId: { $ne: null },
    })).map(String);
    const standalones = await FoodRestaurant.find({
      _id: { $nin: hubIds.map((id) => new mongoose.Types.ObjectId(id)) },
      parentRestaurantId: null,
      status: "approved",
    })
      .select("restaurantId restaurantName parentRestaurantId isMainHub")
      .limit(5)
      .lean();
    standalones.length
      ? ok(`found ${standalones.length} standalone restaurants to check`, standalones.map((r) => r.restaurantId).join(", "))
      : bad("sample", "no standalone restaurant found");
    console.log(`  (restaurants that ARE hubs and were skipped: ${hubIds.length})`);

    section("1. Scope of a standalone restaurant is only itself");
    for (const r of standalones) {
      const scope = await getHubScope(String(r._id));
      const okScope =
        scope.isHubOwner === true &&
        scope.isOutlet === false &&
        scope.hasOutlets === false &&
        scope.scopeIds.length === 1 &&
        scope.scopeIds[0] === String(r._id);
      okScope
        ? ok(`${r.restaurantId} scope = itself only`, `hasOutlets=${scope.hasOutlets}`)
        : bad(`${r.restaurantId} scope`, JSON.stringify({ ids: scope.scopeIds, hasOutlets: scope.hasOutlets }));
      const ids = (await resolveScopeIds(String(r._id))).ids;
      ids.length === 1 && ids[0] === String(r._id)
        ? ok(`${r.restaurantId} default order filter is a single id (no $in widening)`)
        : bad(`${r.restaurantId} default filter`, JSON.stringify(ids));
    }

    section("2. Order list is byte-identical to the pre-change query");
    for (const r of standalones) {
      // Exactly the filter the old code built, run directly against the model.
      const legacyFilter = {
        restaurantId: new mongoose.Types.ObjectId(String(r._id)),
        $or: [
          { "payment.method": { $in: ["cash", "wallet"] } },
          { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
        ],
      };
      const legacyIds = (
        await FoodOrder.find(legacyFilter).select("orderId").sort({ createdAt: -1 }).limit(20).lean()
      ).map((o) => o.orderId);
      const now = await listOrdersRestaurant(String(r._id), { limit: 20 });
      const nowIds = (now.data || []).map((o) => o.orderId);
      JSON.stringify(legacyIds) === JSON.stringify(nowIds)
        ? ok(`${r.restaurantId} returns the same orders in the same order`, `${nowIds.length} orders`)
        : bad(`${r.restaurantId} order list changed`, JSON.stringify({ legacyIds, nowIds }));
      const total = now.meta?.total ?? now.total;
      const legacyTotal = await FoodOrder.countDocuments(legacyFilter);
      Number(total) === Number(legacyTotal)
        ? ok(`${r.restaurantId} pagination total unchanged`, `total=${total}`)
        : bad(`${r.restaurantId} total`, `now=${total} legacy=${legacyTotal}`);
      if (nowIds.length) {
        const first = (now.data || [])[0];
        first.outlet?.isMain === true && first.outlet?.isSelf === true
          ? ok(`${r.restaurantId} orders tag themselves as the main/own branch`, first.outlet.name)
          : bad(`${r.restaurantId} outlet tag`, JSON.stringify(first.outlet));
      }
    }

    section("3. Order detail: own order opens, someone else's still blocked");
    const withOrders = [];
    for (const r of standalones) {
      const order = await FoodOrder.findOne({ restaurantId: r._id }).select("_id orderId").lean();
      if (order) withOrders.push({ r, order });
    }
    if (withOrders.length) {
      const { r, order } = withOrders[0];
      // Old call shape: restaurantId only, no restaurantIds array.
      const detail = await getOrderById(String(order._id), { restaurantId: String(r._id) });
      detail?.orderId === order.orderId
        ? ok("own order detail opens with the legacy single-id call", order.orderId)
        : bad("own detail", JSON.stringify({ got: detail?.orderId, want: order.orderId }));
    }
    if (withOrders.length > 1) {
      const mine = withOrders[0];
      const other = withOrders[1];
      await expectThrow(
        "another restaurant's order detail is still forbidden",
        () => getOrderById(String(other.order._id), { restaurantId: String(mine.r._id) }),
        /Not your restaurant order/i,
      );
      await expectThrow(
        "another restaurant's order status cannot be changed",
        () => updateOrderStatusRestaurant(String(other.order._id), String(mine.r._id), "preparing", ""),
        /Order not found/i,
      );
    }

    section("4. Hub-only powers stay unavailable to a standalone restaurant");
    for (const r of standalones.slice(0, 3)) {
      await expectThrow(
        `${r.restaurantId} cannot act as a restaurant it does not own`,
        () => assertCanActAsOutlet(String(r._id), String(standalones.find((x) => String(x._id) !== String(r._id))._id)),
        /does not belong/i,
      );
      await expectThrow(
        `${r.restaurantId} cannot switch into another restaurant`,
        () => switchToOutletSession(String(r._id), String(standalones.find((x) => String(x._id) !== String(r._id))._id)),
        /does not belong/i,
      );
    }

    section("5. Customer-facing resolver is still a no-op for a normal restaurant");
    for (const r of standalones.slice(0, 3)) {
      const resolved = await resolveNearestOutlet(String(r._id), 22.7196, 75.8577);
      String(resolved.restaurantId) === String(r._id) && resolved.matchedBy === "self"
        ? ok(`${r.restaurantId} resolves to itself`, resolved.matchedBy)
        : bad(`${r.restaurantId} resolver`, JSON.stringify(resolved));
    }
  } finally {
    console.log(`\n==== ${pass} passed, ${fail} failed ====`);
    await disconnectDB();
    if (fail) process.exitCode = 1;
  }
};

run().catch(async (e) => {
  console.error("FATAL", e);
  await disconnectDB();
  process.exit(1);
});
