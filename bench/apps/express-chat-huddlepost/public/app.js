const roomId = new URLSearchParams(location.search).get('room');
const list = document.querySelector('#messages');
const status = document.querySelector('#status');
const composer = document.querySelector('#composer');
const socket = window.io();

function show(message) {
  const item = document.createElement('li');
  const author = document.createElement('strong');
  author.textContent = message.author;
  item.append(author, ' ', message.body);
  list.append(item);
}

socket.on('connect_error', () => {
  status.textContent = 'Could not connect. Sign in and try again.';
});

socket.on('connect', async () => {
  socket.emit('room:open', { roomId });
  const answer = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`);
  if (!answer.ok) {
    status.textContent = 'This room could not be opened.';
    return;
  }
  list.replaceChildren();
  (await answer.json()).reverse().forEach(show);
  status.textContent = '';
});

socket.on('message:new', show);

composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const body = composer.elements.body.value;
  socket.emit('message:send', { roomId, body }, (answer) => {
    if (answer.error) status.textContent = answer.error;
    else composer.reset();
  });
});
