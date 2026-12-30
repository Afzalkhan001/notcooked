const formatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatDate(date: Date | null) {
  return date ? formatter.format(date) : "No due date";
}

export function isOverdue(date: Date | null, status: string) {
  return date !== null && status !== "DONE" && date.getTime() < Date.now();
}
