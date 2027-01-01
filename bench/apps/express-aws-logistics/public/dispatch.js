const signInForm = document.getElementById('sign-in');
const board = document.getElementById('board');
const counts = document.getElementById('counts');
const waitingRows = document.getElementById('waiting');
const message = document.getElementById('message');

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error ?? 'Something went wrong');
  return data;
}

function cell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function courierPicker(parcel, couriers) {
  const select = document.createElement('select');
  select.append(new Option('Choose a courier', ''));
  for (const courier of couriers) {
    select.append(new Option(`${courier.name} (${courier.jobs})`, courier.id));
  }
  select.addEventListener('change', async () => {
    try {
      await api('/api/dispatch/assign', {
        method: 'POST',
        body: { parcelId: parcel.id, courierId: Number(select.value) },
      });
      await loadBoard();
    } catch (error) {
      message.textContent = error.message;
    }
  });
  const td = document.createElement('td');
  td.append(select);
  return td;
}

async function loadBoard() {
  const { waiting, couriers } = await api('/api/dispatch/board');
  counts.textContent = `${waiting.length} parcels are waiting for a courier`;
  waitingRows.replaceChildren(
    ...waiting.map((parcel) => {
      const row = document.createElement('tr');
      row.append(
        cell(parcel.tracking_code),
        cell(`${parcel.recipient_name}, ${parcel.recipient_address}`),
        cell(parcel.recipient_postcode),
        courierPicker(parcel, couriers),
      );
      return row;
    }),
  );
}

async function show() {
  const me = JSON.parse(localStorage.getItem('pw_me') ?? 'null');
  if (me?.role !== 'dispatcher') {
    signInForm.hidden = false;
    board.hidden = true;
    message.textContent = me ? 'This page is for dispatchers' : '';
    return;
  }
  signInForm.hidden = true;
  board.hidden = false;
  await loadBoard();
}

signInForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(signInForm);
  try {
    const { user } = await api('/api/auth/login', {
      method: 'POST',
      body: { email: form.get('email'), password: form.get('password') },
    });
    localStorage.setItem('pw_me', JSON.stringify({ name: user.name, role: user.role }));
    await show();
  } catch (error) {
    message.textContent = error.message;
  }
});

show().catch((error) => {
  message.textContent = error.message;
});
