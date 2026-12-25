// Next runs this once when the server starts.
export async function register(): Promise<void> {
  // Written this way, webpack leaves the import out of anything but the Node server.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startAlerts } = await import("./alerts");
    startAlerts();
    const { startPcChecks } = await import("./pcs");
    startPcChecks();
  }
}
