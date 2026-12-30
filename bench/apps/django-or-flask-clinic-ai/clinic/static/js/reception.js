(function () {
  const token = document.querySelector('meta[name="csrf-token"]').content;
  const message = document.getElementById('message');
  const rows = Array.from(document.querySelectorAll('tr[data-visit]'));

  const picked = () => rows.filter((row) => row.querySelector('input').checked);

  async function post(row, action) {
    const res = await fetch(`/reception/appointments/${row.dataset.visit}/${action}`, {
      method: 'POST',
      headers: { 'X-CSRFToken': token },
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error);
    return body;
  }

  document.getElementById('search').addEventListener('input', (event) => {
    const wanted = event.target.value.toLowerCase();
    rows.forEach((row) => {
      row.hidden = !row.querySelector('.name').textContent.toLowerCase().includes(wanted);
    });
  });

  document.getElementById('remind').addEventListener('click', () => {
    const chosen = picked();
    chosen.forEach(async (row) => {
      await post(row, 'remind');
      row.querySelector('.state').textContent = 'reminded';
    });
    message.textContent = `${chosen.length} reminders sent.`;
  });

  document.getElementById('cover').addEventListener('click', async () => {
    try {
      await Promise.all(
        picked().map(async (row) => {
          const { covered } = await post(row, 'cover');
          row.querySelector('.state').textContent = covered ? 'insured' : 'not insured';
        }),
      );
      message.textContent = 'Insurance checked.';
    } catch (err) {
      message.textContent = `Not everything was checked: ${err.message}`;
    }
  });
})();
