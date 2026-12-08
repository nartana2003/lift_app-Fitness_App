import type { Page } from "@playwright/test";

/** Write reminder settings straight into Dexie meta, the way an older build saved usual gym days, then reload. */
export async function seedReminders(page: Page, value: Record<string, unknown>) {
  await page.evaluate(
    (v) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("lift");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("meta", "readwrite");
          tx.objectStore("meta").put({ key: "reminders", value: v });
          tx.oncomplete = () => (open.result.close(), resolve());
          tx.onerror = () => reject(tx.error);
        };
      }),
    value,
  );
  await page.reload();
  await page.waitForLoadState("networkidle");
}
