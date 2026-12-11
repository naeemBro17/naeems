// Fix 87: the last step of the full `npm run verify` (never verify:quick).
// Looks for test orders still on the live shop (any status) that belong to
// the fixed test identity (e2e/helpers/leftoverOrders.ts), tries once more
// to delete them the safe way (admin_delete_orders, with its retry), and
// exits 1 if any are still there, so the verify run fails.
// Run by scripts/verify.mjs with vite-node; prints one line when all is well.
import { removeLeftoverTestOrders, testSessions } from '../e2e/helpers/leftoverOrders';

const GREEN = '\u001b[32m';
const RED = '\u001b[31m';
const RESET = '\u001b[0m';

async function main(): Promise<number> {
  const sessions = await testSessions();
  if (!sessions) {
    console.log('leftover test orders: not checked (no test accounts in .env.e2e)');
    return 0;
  }
  const result = await removeLeftoverTestOrders(sessions.admin, sessions.customer.userId);
  const left: string[] = [];
  if (result.error) left.push(result.error);
  if (result.keptBooked.length > 0) {
    left.push(
      `${result.keptBooked.map((o) => o.order_number).join(', ')} have a Steadfast consignment id the tests never use, ` +
        'so they were NOT deleted. Check them by hand (Admin → Orders).'
    );
  }
  if (left.length > 0) {
    console.log(`${RED}LEFTOVER TEST ORDERS ON THE LIVE SHOP:\n${left.join('\n')}${RESET}`);
    return 1;
  }
  if (result.removed > 0) {
    console.log(`${GREEN}leftover test orders: found ${result.found}, cleaned up ${result.removed} — none left${RESET}`);
  } else {
    console.log(`${GREEN}no leftover test orders${RESET}`);
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.log(`${RED}LEFTOVER TEST ORDERS: the check could not run: ${err instanceof Error ? err.message : String(err)}${RESET}`);
    process.exit(1);
  }
);
