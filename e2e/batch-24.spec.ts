import { devices } from '@playwright/test';
import { test, expect } from './fixtures';
import { blockAdTracking } from './helpers/tracking';
import { E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD, E2E_EMAIL, E2E_MOD_PASSWORD, E2E_PASSWORD } from './helpers/env';
import {
  callFunction,
  passwordSession,
  makeTestProduct,
  placeTestOrder,
  rpc,
  select,
  update,
  upsertSettings,
  useSessionInPage,
  type TestSession,
} from './helpers/api';
import { tryDeleteTestOrders } from './helpers/orderCleanup';
import { mockGuestCheckoutOff } from './helpers/guestCheckout';

// Batch 24: admin team, activity log, order number format, deleting orders
// with the Safety Lock, price edits, the customer's delivery status and the
// editable checkout text. Signs in as a dedicated TEST Super Admin (never
// Naeem's own account), a throwaway test moderator, and the usual test
// customer. Every order and the moderator are deleted again in afterAll,
// and the settings it touches are put back exactly as they were.

const MOD_USERNAME = 'e2e.mod';
// Batch 25: a staff member gets their permissions from a role.
const ROLE_NAME = 'E2E Orders only';
const TEXT_TITLE = 'E2E title check';

test.describe.configure({ mode: 'serial' });

test.skip(
  !E2E_ADMIN_EMAIL || !E2E_ADMIN_PASSWORD || !E2E_MOD_PASSWORD || !E2E_EMAIL || !E2E_PASSWORD,
  'Needs the Batch 24 test accounts in .env.e2e (see reports/batch-24.txt).'
);

let admin: TestSession;
let customer: TestSession;
let moderatorId = '';
let product: { id: string; name: string };
const createdOrderIds: string[] = [];
let originalFormat: { prefix: string; next_number: number; suffix: string } | null = null;
let originalTexts: { key: string; value: string }[] = [];

async function freshAdmin(): Promise<TestSession> {
  admin = await passwordSession(E2E_ADMIN_EMAIL, E2E_ADMIN_PASSWORD);
  return admin;
}

async function moderatorSession(): Promise<TestSession> {
  return passwordSession(`${MOD_USERNAME}@staff.naeems.internal`, E2E_MOD_PASSWORD);
}

async function setModerator(permissions: string[], disabled = false): Promise<void> {
  const res = await callFunction<{ ok: boolean; error?: string }>(admin.accessToken, 'admin-team', {
    action: 'update',
    userId: moderatorId,
    fullName: 'E2E Moderator',
    phone: '01700000000',
    permissions,
    disabled,
  });
  expect(res.ok, res.error).toBe(true);
}

async function newOrder(quantity = 1): Promise<{ id: string; orderNumber: string }> {
  const order = await placeTestOrder(customer.accessToken, product.id, quantity);
  createdOrderIds.push(order.id);
  return order;
}

async function setStatus(orderId: string, status: string): Promise<void> {
  const res = await rpc(admin.accessToken, 'admin_set_order_status', { p_order_id: orderId, p_new_status: status });
  expect(res.ok, res.error ?? '').toBe(true);
}

async function deleteAsAdmin(ids: string[]): Promise<{ order_id: string; deleted: boolean; reason: string | null }[]> {
  const res = await rpc<{ order_id: string; deleted: boolean; reason: string | null }[]>(
    admin.accessToken,
    'admin_delete_orders',
    { p_order_ids: ids }
  );
  expect(res.ok, res.error ?? '').toBe(true);
  return res.data ?? [];
}

async function deleteTestRole(): Promise<void> {
  const roles = await rpc<{ id: string; name: string }[]>(admin.accessToken, 'admin_role_list');
  for (const role of roles.data ?? []) {
    if (role.name === ROLE_NAME) await rpc(admin.accessToken, 'admin_role_delete', { p_id: role.id });
  }
}

test.beforeAll(async () => {
  await freshAdmin();
  customer = await passwordSession(E2E_EMAIL, E2E_PASSWORD);
  product = await makeTestProduct();

  // A moderator left over from an interrupted run is removed first.
  const team = await rpc<{ id: string; username: string }[]>(admin.accessToken, 'admin_team_list');
  for (const member of team.data ?? []) {
    if (member.username === MOD_USERNAME) {
      await callFunction(admin.accessToken, 'admin-team', { action: 'delete', userId: member.id });
    }
  }

  await deleteTestRole();

  const format = await rpc<{ prefix: string; next_number: number; suffix: string }[]>(
    admin.accessToken,
    'admin_order_number_info'
  );
  originalFormat = format.data?.[0] ?? null;
  const texts = await select<{ key: string; value: string }[]>(
    null,
    'app_settings?select=key,value&key=in.(text_checkout_signin_title,text_checkout_signin_message)'
  );
  originalTexts = texts.data ?? [];
});

test.afterAll(async () => {
  test.setTimeout(90_000);
  await freshAdmin();
  // Any order left (late-stage ones need the Safety Lock, opened for a
  // minute with a fresh password sign-in, then closed again).
  // Fix 87: the answer is checked and tried again (helpers/orderCleanup).
  const ordersLeft = await tryDeleteTestOrders(admin.accessToken, createdOrderIds, { lock: true });
  if (moderatorId) {
    await callFunction(admin.accessToken, 'admin-team', { action: 'delete', userId: moderatorId });
  }
  await deleteTestRole();
  if (originalFormat) {
    const now = await rpc<{ next_number: number }[]>(admin.accessToken, 'admin_order_number_info');
    await rpc(admin.accessToken, 'admin_set_order_number_format', {
      p_prefix: originalFormat.prefix,
      p_next_number: now.data?.[0]?.next_number ?? originalFormat.next_number,
      p_suffix: originalFormat.suffix,
    });
  }
  const restore = ['text_checkout_signin_title', 'text_checkout_signin_message'].map((key) => ({
    key,
    value: originalTexts.find((t) => t.key === key)?.value ?? '',
  }));
  await upsertSettings(admin.accessToken, restore);
  if (ordersLeft) throw ordersLeft;
});

test('Super Admin adds a moderator with only "View orders"', async ({ page }) => {
  test.setTimeout(60_000);
  await useSessionInPage(page, admin);
  // Batch 25: the switches live on a role (Team → Roles); all start OFF.
  await page.goto('/admin?tab=team&tview=roles');
  await page.getByRole('button', { name: 'Create role' }).first().click();
  const roleSheet = page.getByRole('dialog', { name: 'Create role' });
  await roleSheet.getByLabel('Role name').fill(ROLE_NAME);
  for (const sw of await roleSheet.getByRole('switch').all()) {
    await expect(sw).toHaveAttribute('aria-checked', 'false');
  }
  await roleSheet.getByRole('switch', { name: 'View orders' }).click();
  await roleSheet.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByText(`Role "${ROLE_NAME}" created`)).toBeVisible({ timeout: 15_000 });

  await page.getByRole('tab', { name: /Staff/ }).click();
  await page.getByRole('button', { name: 'Add staff member' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Add staff member' });
  await sheet.getByLabel('Username').fill(MOD_USERNAME);
  await sheet.getByLabel('Full name').fill('E2E Moderator');
  await sheet.getByLabel('Phone').fill('01700000000');
  await sheet.getByLabel('Password', { exact: true }).fill(E2E_MOD_PASSWORD);
  await sheet.getByLabel('Role', { exact: true }).selectOption({ label: ROLE_NAME });
  await sheet.getByRole('button', { name: 'Add staff member' }).click();
  await expect(page.getByText(`"${MOD_USERNAME}" added as ${ROLE_NAME}`)).toBeVisible({ timeout: 15_000 });

  // The member row shows the role, and their sheet lists only View orders.
  const row = page.locator('.admin-order-row', { hasText: MOD_USERNAME });
  await expect(row.getByTestId('member-role')).toHaveText(ROLE_NAME);
  await row.click();
  const edit = page.getByRole('dialog', { name: `Staff: ${MOD_USERNAME}` });
  await expect(edit.getByRole('list', { name: 'Permissions from their role' })).toHaveText('View orders');

  const team = await rpc<{ id: string; username: string; permissions: string[] }[]>(admin.accessToken, 'admin_team_list');
  const member = team.data?.find((m) => m.username === MOD_USERNAME);
  expect(member).toBeTruthy();
  moderatorId = member!.id;
  expect(member!.permissions).toEqual(['view_orders']);
});

test('Staff login works, and the moderator sees only Orders', async ({ page }) => {
  await page.goto('/admin-access');
  await page.getByRole('tab', { name: 'Staff login' }).click();
  await page.getByLabel('Username').fill(MOD_USERNAME);
  await page.getByLabel('Password', { exact: true }).fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByRole('alert')).toHaveText('Username or password is incorrect');

  await page.getByLabel('Password', { exact: true }).fill(E2E_MOD_PASSWORD);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page).toHaveURL(/\/admin/, { timeout: 15_000 });
  // Batch 25: Home (everyone) + what the role allows, and nothing else.
  await expect(page.locator('.adm-tabbar__tab').first()).toBeVisible();
  const labels = await page.locator('.adm-tabbar__tab .adm-tabbar__label').allInnerTexts();
  expect(labels.map((t) => t.trim())).toEqual(['Home', 'Orders', 'Shopping list', 'My Profile']);
  await expect(page.locator('.adm-page-header__eyebrow')).toHaveText(`NAEEM'S ${ROLE_NAME.toUpperCase()}`);
  await page.locator('.adm-tabbar__tab', { hasText: 'My Profile' }).click();
  await expect(page.getByRole('main')).toContainText(MOD_USERNAME);
});

test('Direct API calls outside the moderator\'s permissions are refused', async () => {
  const mod = await moderatorSession();
  const order = await newOrder();

  // Allowed: reading orders.
  const read = await select<{ id: string }[]>(mod.accessToken, `orders?select=id&id=eq.${order.id}`);
  expect(read.data?.length).toBe(1);

  // Refused: changing a status.
  const status = await rpc(mod.accessToken, 'admin_set_order_status', { p_order_id: order.id, p_new_status: 'confirmed' });
  expect(status.ok).toBe(false);
  expect(status.error).toContain('Not authorized');

  // Refused: editing a product (no row is changed).
  const edit = await update<unknown[]>(mod.accessToken, `products?id=eq.${product.id}`, { retail_price: 1 });
  expect(edit.ok === false || (Array.isArray(edit.data) && edit.data.length === 0)).toBe(true);
  const unchanged = await select<{ retail_price: number }[]>(admin.accessToken, `products?select=retail_price&id=eq.${product.id}`);
  expect(Number(unchanged.data?.[0]?.retail_price)).toBe(1000);

  // Refused: the Activity Log (nothing comes back), price edits, deleting,
  // the Team list, and the Safety Lock.
  const log = await select<unknown[]>(mod.accessToken, 'activity_log?select=id&limit=5');
  expect(log.data ?? []).toHaveLength(0);
  const items = await select<{ id: string }[]>(admin.accessToken, `order_items?select=id&order_id=eq.${order.id}`);
  const price = await rpc(mod.accessToken, 'admin_update_order_item_price', {
    p_item_id: items.data![0].id,
    p_new_unit_price: 1,
  });
  expect(price.error).toContain('Not authorized');
  const del = await rpc(mod.accessToken, 'admin_delete_orders', { p_order_ids: [order.id] });
  expect(del.error).toContain('Not authorized');
  const team = await rpc<unknown[]>(mod.accessToken, 'admin_team_list');
  expect(team.data ?? []).toHaveLength(0);
  const lock = await rpc(mod.accessToken, 'admin_open_delete_lock', { p_seconds: 5 });
  expect(lock.error).toContain('Not authorized');
  const teamFn = await callFunction<{ ok: boolean }>(mod.accessToken, 'admin-team', {
    action: 'update',
    userId: mod.userId,
    permissions: ['edit_products'],
  });
  expect(teamFn.ok).toBe(false);
});

test('Activity Log shows who did what, by username', async ({ page }) => {
  const adminName = (
    await select<{ username: string }[]>(admin.accessToken, `staff_members?select=username&id=eq.${admin.userId}`)
  ).data?.[0]?.username;
  expect(adminName).toBeTruthy();

  const rows = await select<{ actor_username: string; action: string; entity_label: string }[]>(
    admin.accessToken,
    `activity_log?select=actor_username,action,entity_label&entity_label=eq.${MOD_USERNAME}&order=id.desc&limit=20`
  );
  const actions = (rows.data ?? []).map((r) => `${r.actor_username}:${r.action}`);
  expect(actions).toContain(`${adminName}:team.moderator_added`);
  expect(actions).toContain(`${adminName}:team.permissions_changed`);
  expect(actions).toContain(`${MOD_USERNAME}:staff.login`);

  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=activity&lperson=${MOD_USERNAME}`);
  await expect(page.locator('.activity-row').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.activity-row__who').first()).toHaveText(MOD_USERNAME);
  await expect(page.locator('.activity-row', { hasText: 'Signed in' }).first()).toBeVisible();

  // Back keeps the filter (it lives in the URL).
  await page.goto('/shop');
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`lperson=${MOD_USERNAME.replace('.', '\\.')}`));
});

test('Order number preview, and the next order uses it', async ({ page }) => {
  test.setTimeout(60_000);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=settings&sset=order-number');
  const preview = page.getByTestId('order-number-preview');
  await expect(preview).toContainText('Next order will be:', { timeout: 15_000 });
  const before = await rpc<{ prefix: string; next_number: number; suffix: string }[]>(admin.accessToken, 'admin_order_number_info');
  const format = before.data![0];
  await expect(preview).toContainText(`${format.prefix}${format.next_number}${format.suffix}`);

  const panel = page.locator('.admin-panel', { hasText: 'Orders: order number' });
  // The next number can never go down.
  await page.getByLabel('Next number').fill(String(format.next_number - 1));
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/can only go up/).first()).toBeVisible();
  const down = await rpc(admin.accessToken, 'admin_set_order_number_format', {
    p_prefix: format.prefix,
    p_next_number: format.next_number - 1,
    p_suffix: format.suffix,
  });
  expect(down.error).toContain('can only go up');

  await page.getByLabel('Next number').fill(String(format.next_number));
  await page.getByLabel('Suffix').fill('-T');
  const expected = `${format.prefix}${format.next_number}-T`;
  await expect(preview).toContainText(`Next order will be: ${expected}`);
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Order number format saved')).toBeVisible({ timeout: 15_000 });

  const order = await newOrder();
  expect(order.orderNumber).toBe(expected);

  const restore = await rpc(admin.accessToken, 'admin_set_order_number_format', {
    p_prefix: format.prefix,
    p_next_number: format.next_number + 1,
    p_suffix: format.suffix,
  });
  expect(restore.ok, restore.error ?? '').toBe(true);
});

test('Deleting an order: the typed number, the message, the Activity Log', async ({ page }) => {
  test.setTimeout(60_000);
  // Batch 61: the order is of a made-up "keep selling" product with no
  // lots (helpers/api makeTestProduct), so no stock moves here. Stock
  // coming back on delete is tested in e2e/sql/batch-45-inventory.sql
  // ("deleting the order gives the 2 back", Inventory mode On and Off).
  const order = await newOrder(2);

  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=orders&order=${order.id}`);
  // Batch 39 Part 5.3: the Careful actions flow (fix 1.38.1) — "Delete…"
  // only opens the box, which asks for the order number to be typed.
  // Fix 167: careful actions sit in a closed line.
  await page.getByTestId('careful-toggle').click();
  await page.getByTestId('careful-delete').click();
  const dialog = page.getByRole('dialog', { name: `Delete order ${order.orderNumber}?` });
  await expect(dialog).toContainText('Stock for the items will be put back');
  await expect(dialog.getByRole('button', { name: 'Delete order', exact: true })).toBeDisabled();
  await dialog.getByTestId('delete-orders-input').fill(order.orderNumber.replace(/\D/g, ''));
  await dialog.getByRole('button', { name: 'Delete order', exact: true }).click();
  await expect(page.getByText(`Order ${order.orderNumber} deleted`)).toBeVisible({ timeout: 15_000 });

  const gone = await select<unknown[]>(admin.accessToken, `orders?select=id&id=eq.${order.id}`);
  expect(gone.data).toHaveLength(0);
  // Recorded with the order number, customer and total.
  const log = await select<{ action: string; details: { customer_name: string; total: number } }[]>(
    admin.accessToken,
    `activity_log?select=action,details&action=eq.order.deleted&entity_label=eq.${order.orderNumber}`
  );
  expect(log.data?.[0]?.details.customer_name).toBe('E2E Test Customer');
});

test('Safety Lock: a shipped order cannot be deleted until the lock is off, and the lock turns itself back on', async ({ page }) => {
  test.setTimeout(90_000);
  const shipped = await newOrder();
  await setStatus(shipped.id, 'confirmed');
  await setStatus(shipped.id, 'shipped');

  // Locked, even for the Super Admin, even straight through the API.
  let result = await deleteAsAdmin([shipped.id]);
  expect(result[0].deleted).toBe(false);
  expect(result[0].reason).toContain('Locked');

  // The order screen shows why.
  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=orders&order=${shipped.id}`);
  // Fix 1.38.1 (Careful actions): the Delete row explains it, and its
  // button stays off while the lock is on.
  // Fix 167: careful actions sit in a closed line.
  await page.getByTestId('careful-toggle').click({ timeout: 15_000 });
  await expect(page.getByText("Booked or sent orders need the Safety Lock ('Allow deleting orders at any stage').")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('careful-delete')).toBeDisabled();

  // Turning it off needs a fresh password sign-in (a short test window of
  // 6 seconds instead of 15 minutes).
  await freshAdmin();
  const opened = await rpc<string>(admin.accessToken, 'admin_open_delete_lock', { p_seconds: 6 });
  expect(opened.ok, opened.error ?? '').toBe(true);

  result = await deleteAsAdmin([shipped.id]);
  expect(result[0].deleted).toBe(true);

  // Another shipped order, after the window has passed: locked again.
  const later = await newOrder();
  await setStatus(later.id, 'confirmed');
  await setStatus(later.id, 'shipped');
  await page.waitForTimeout(7_000);
  result = await deleteAsAdmin([later.id]);
  expect(result[0].deleted).toBe(false);
  const until = await rpc<string | null>(admin.accessToken, 'admin_delete_lock_until');
  expect(until.data).toBeNull();

  // Both switches were recorded.
  const log = await select<{ action: string }[]>(
    admin.accessToken,
    `activity_log?select=action&action=like.safety.*&actor_id=eq.${admin.userId}&order=id.desc&limit=3`
  );
  expect((log.data ?? []).map((r) => r.action)).toContain('safety.delete_lock_off');
});

test('A moderator with "Delete early orders" can delete a Pending or Confirmed (not booked) order but not a sent one', async () => {
  // Fix 1.38.1 changed the rule on purpose: not booked and not sent = early
  // (Pending or Confirmed); a sent order still needs the Safety Lock.
  await setModerator(['view_orders', 'delete_early_orders']);
  const mod = await moderatorSession();
  const pending = await newOrder();
  const confirmed = await newOrder();
  await setStatus(confirmed.id, 'confirmed');
  const sent = await newOrder();
  await setStatus(sent.id, 'confirmed');
  await setStatus(sent.id, 'shipped');

  const res = await rpc<{ order_id: string; deleted: boolean; reason: string | null }[]>(
    mod.accessToken,
    'admin_delete_orders',
    { p_order_ids: [pending.id, confirmed.id, sent.id] }
  );
  expect(res.ok, res.error ?? '').toBe(true);
  const byId = new Map((res.data ?? []).map((r) => [r.order_id, r]));
  expect(byId.get(pending.id)?.deleted).toBe(true);
  expect(byId.get(confirmed.id)?.deleted).toBe(true);
  expect(byId.get(sent.id)?.deleted).toBe(false);
});

test('Price edit recalculates the total; a moderator cannot do it', async ({ page }) => {
  test.setTimeout(60_000);
  const order = await newOrder(2);
  const [row] = (
    await select<{ total: number; delivery_fee: number }[]>(admin.accessToken, `orders?select=total,delivery_fee&id=eq.${order.id}`)
  ).data!;

  await useSessionInPage(page, admin);
  await page.goto(`/admin?tab=orders&order=${order.id}`);
  // Batch 31 Part 4: prices are edited only in the Edit order sheet (the
  // pen beside the close button); the inline "Edit price" link is gone.
  await expect(page.getByRole('button', { name: `Edit price of ${product.name}` })).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole('button', { name: 'Edit order' }).click();
  await page.getByLabel(`Price of ${product.name}`).fill('100');
  // Batch 32 Part 3: Edit order is a page; saving returns to the order.
  await page.getByTestId('edit-order-page').getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('edit-order-page')).toHaveCount(0, { timeout: 15_000 });

  const [after] = (
    await select<{ total: number; subtotal: number }[]>(admin.accessToken, `orders?select=total,subtotal&id=eq.${order.id}`)
  ).data!;
  expect(Number(after.subtotal)).toBe(200);
  expect(Number(after.total)).toBe(200 + Number(row.delivery_fee));

  // Batch 25: internal history notes live in the staff-only table.
  const history = await select<{ note: string; changed_by_username: string }[]>(
    admin.accessToken,
    `order_history_private?select=note,changed_by_username&order_id=eq.${order.id}&note=like.Price*`
  );
  expect(history.data?.[0]?.note).toContain('→ ৳100');

  const mod = await moderatorSession();
  const items = await select<{ id: string }[]>(admin.accessToken, `order_items?select=id&order_id=eq.${order.id}`);
  const refused = await rpc(mod.accessToken, 'admin_update_order_item_price', {
    p_item_id: items.data![0].id,
    p_new_unit_price: 0,
  });
  expect(refused.error).toContain('Not authorized');
});

test('The customer sees a friendly delivery status, for their own orders only', async ({ page }) => {
  test.setTimeout(60_000);
  const order = await newOrder();
  await setStatus(order.id, 'confirmed');
  await setStatus(order.id, 'shipped');
  const courier = await rpc(admin.accessToken, 'admin_update_steadfast_status', {
    p_order_id: order.id,
    p_courier_status: 'pending',
    p_mark_delivered: false,
  });
  expect(courier.ok, courier.error ?? '').toBe(true);

  // An order that is not theirs (a manual order with no account linked).
  const manual = await rpc<{ order_id: string }[]>(admin.accessToken, 'admin_create_order', {
    p_source: 'phone',
    p_items: [{ product_id: product.id, variant_id: null, quantity: 1 }],
    p_full_name: 'E2E Someone Else',
    p_phone: '01799999999',
    p_division: 'Dhaka',
    p_district: 'Dhaka',
    p_thana: 'Gulshan',
    p_address_line: 'Not the test customer (e2e)',
    p_delivery_zone: 'inside_dhaka',
    p_delivery_fee: 70,
  });
  expect(manual.ok, manual.error ?? '').toBe(true);
  const manualId = manual.data![0].order_id;
  createdOrderIds.push(manualId);

  const foreign = await select<unknown[]>(customer.accessToken, `orders?select=id&id=eq.${manualId}`);
  expect(foreign.data).toHaveLength(0);

  await useSessionInPage(page, customer);
  await page.goto(`/orders/${order.id}`);
  // Batch 35: one set of names ("In transit"); the current step shows when
  // it was reached; Placed, Confirmed, Handed to Courier and In transit are
  // reached (Fix 76.1: six steps).
  await expect(page.getByTestId('delivery-status')).toHaveText('In Transit', { timeout: 15_000 });
  await expect(page.locator('.ot-step--current .ot-step__time')).toBeVisible();
  await expect(page.locator('.order-timeline__step--reached')).toHaveCount(4);
  await expect(page.getByText('Track parcel on Steadfast →')).toHaveCount(0);

  await page.goto(`/orders/${manualId}`);
  await expect(page.getByText('Order not found')).toBeVisible({ timeout: 15_000 });
});

test('The checkout sign-in note can be edited, and reset to default', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=design&dset=texts');
  // Batch 27: the Texts panel now has a second group (product page trust
  // boxes), so this scopes to the checkout note's own group.
  const texts = page.locator('.texts-group', { hasText: 'Checkout sign-in note' });
  await texts.getByLabel('Title').fill(TEXT_TITLE);
  await texts.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Text saved')).toBeVisible({ timeout: 15_000 });

  const checkoutTitle = async (): Promise<string> => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      baseURL: test.info().project.use.baseURL,
    });
    const shopper = await context.newPage();
    await blockAdTracking(shopper);
    // Fix 170: this note shows only while ordering needs login.
    await mockGuestCheckoutOff(shopper);
    await shopper.goto('/shop');
    await shopper.waitForSelector('.product-card');
    await shopper.getByRole('button', { name: /^Add .* to cart$/ }).first().click();
    await shopper.goto('/cart');
    await shopper.getByRole('button', { name: 'Checkout' }).click();
    const title = (await shopper.locator('.sheet-title').first().innerText()).trim();
    await context.close();
    return title;
  };

  expect(await checkoutTitle()).toBe(TEXT_TITLE);

  await texts.getByRole('button', { name: 'Reset to default' }).click();
  await expect(page.getByText('Back to the default text')).toBeVisible({ timeout: 15_000 });
  expect(await checkoutTitle()).toBe('Almost done!');
});

test('Disabling the moderator blocks them straight away', async ({ page }) => {
  test.setTimeout(60_000);
  const modBefore = await moderatorSession();

  await useSessionInPage(page, admin);
  await page.goto('/admin?tab=team');
  await page.locator('.admin-order-row', { hasText: MOD_USERNAME }).click();
  const edit = page.getByRole('dialog', { name: `Staff: ${MOD_USERNAME}` });
  await edit.getByRole('switch', { name: 'Disabled' }).click();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible({ timeout: 15_000 });

  // The login they already had stops working on their next action.
  const can = await rpc<boolean>(modBefore.accessToken, 'staff_can', { p_perm: 'view_orders' });
  expect(can.data).toBe(false);
  const orders = await select<unknown[]>(modBefore.accessToken, 'orders?select=id&limit=1');
  expect(orders.data ?? []).toHaveLength(0);

  // And they cannot sign in again.
  await expect(moderatorSession()).rejects.toThrow();
});
