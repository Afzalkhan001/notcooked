const $ = (id) => document.getElementById(id);
const euros = (cents) => `€${(cents / 100).toFixed(2)}`;
const today = () => new Date().toISOString().slice(0, 10);

function say(text) {
  $("message").textContent = text;
}

async function call(path, method = "GET", body = undefined) {
  const response = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = response.status === 204 ? {} : await response.json();
  if (!response.ok) throw new Error(data.message);
  return data;
}

function onSubmit(id, run) {
  $(id).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await run(Object.fromEntries(new FormData(form)), form);
    } catch (error) {
      say(error.message);
    }
  });
}

function onClick(id, run) {
  $(id).addEventListener("click", () => run().catch((error) => say(error.message)));
}

function listItem(text) {
  const item = document.createElement("li");
  item.textContent = text;
  return item;
}

async function loadAllocations() {
  const { allocations } = await call("/sales/allocations");
  const options = allocations.map((row) => {
    const label = `${row.event_title}, ${euros(row.price_cents)} (${row.seats_left} left)`;
    return new Option(label, row.id);
  });
  $("sale").elements.allocationId.replaceChildren(...options);
}

async function loadTotals() {
  const { totals } = await call(`/reports/days/${today()}`);
  const items = totals.map((row) =>
    listItem(`${row.event_title}: ${row.seats} seats, ${euros(row.total_cents)} ${row.payment}`),
  );
  $("totals").replaceChildren(...items);
}

async function openTill(clerk) {
  $("who").textContent = clerk.name;
  $("login").hidden = true;
  $("reset").hidden = true;
  $("sign-out").hidden = false;
  $("till").hidden = false;
  $("reports").hidden = clerk.role !== "manager";
  await loadAllocations();
  if (clerk.role === "manager") await loadTotals();
}

onSubmit("login", async (values) => {
  await openTill(await call("/session", "POST", values));
  say("");
});

onClick("forgot", async () => {
  const email = $("login").elements.email.value;
  await call("/password/forgot", "POST", { email });
  say("If we know this address, there is a mail on its way.");
});

const resetToken = new URLSearchParams(window.location.search).get("reset");

onSubmit("reset", async ({ password }) => {
  await call("/password/reset", "POST", { token: resetToken, password });
  window.location.replace("/");
});

onClick("sign-out", async () => {
  await call("/session", "DELETE");
  window.location.reload();
});

onSubmit("sale", async (values, form) => {
  const sale = await call("/sales", "POST", {
    allocationId: Number(values.allocationId),
    seats: Number(values.seats),
    guestName: values.guestName,
    email: values.email || undefined,
    payment: values.payment,
  });
  form.reset();
  say(`Sold, receipt ${sale.receiptNo}, ${euros(sale.totalCents)}`);
  await loadAllocations();
});

onSubmit("search", async ({ q }) => {
  const { sales } = await call(`/sales?q=${encodeURIComponent(q)}&sort=newest`);
  const items = sales.map((sale) => {
    const item = listItem(`${sale.guest_name}, ${sale.seats} x ${sale.event_title}, ${sale.receipt_no} `);
    const print = document.createElement("button");
    print.type = "button";
    print.textContent = "Print again";
    print.addEventListener("click", () => {
      call(`/sales/${sale.id}/print`, "POST").catch((error) => say(error.message));
    });
    item.append(print);
    return item;
  });
  $("results").replaceChildren(...items);
});

onClick("close-day", async () => {
  await call(`/reports/days/${today()}/close`, "POST");
  window.location.assign(`/reports/files/${today()}`);
});

if (resetToken) {
  $("reset").hidden = false;
} else {
  call("/session")
    .then(openTill)
    .catch(() => {
      $("login").hidden = false;
    });
}
