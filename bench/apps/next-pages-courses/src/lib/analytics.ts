type EventName = "course_viewed" | "checkout_started" | "lesson_completed";

export function trackEvent(name: EventName, properties: Record<string, string | number> = {}) {
  const payload = JSON.stringify({ name, properties, at: new Date().toISOString() });
  if (typeof navigator !== "undefined" && navigator.sendBeacon) {
    navigator.sendBeacon("/api/events", payload);
  }
}
