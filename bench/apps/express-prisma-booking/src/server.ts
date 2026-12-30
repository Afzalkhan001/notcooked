import { createApp } from "./app";
import { sendDueReminders } from "./jobs/reminders";

const port = Number(process.env.PORT ?? 4000);

createApp().listen(port, () => {
  console.log(`API listening on ${port}`);
});

setInterval(() => {
  sendDueReminders().catch((err) => console.error("reminder run failed", err));
}, 15 * 60 * 1000);
