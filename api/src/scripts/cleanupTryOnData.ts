import { cleanupExpiredTryOnGuestData } from "../lib/tryonLifecycle";

async function main() {
  const deletedUsers = await cleanupExpiredTryOnGuestData();
  console.log(JSON.stringify({ ok: true, deletedUsers }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error?.message || String(error) }, null, 2));
  process.exit(1);
});
