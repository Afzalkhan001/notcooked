import asyncio
from collections import defaultdict
from uuid import UUID

from anyio import from_thread, to_thread
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.db import SessionLocal
from app.models import Booking
from app.security import customer_from_token

router = APIRouter()


class Channels:
    def __init__(self) -> None:
        self.sockets: dict[str, set[WebSocket]] = defaultdict(set)

    async def follow(self, name: str, socket: WebSocket) -> None:
        self.sockets[name].add(socket)
        try:
            while True:
                await socket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            self.sockets[name].discard(socket)
            if not self.sockets[name]:
                del self.sockets[name]

    async def send(self, name: str, payload: dict) -> None:
        for socket in list(self.sockets.get(name, ())):
            try:
                await socket.send_json(payload)
            except RuntimeError:
                self.sockets[name].discard(socket)


channels = Channels()


def publish(booking: Booking) -> None:
    summary = {"id": str(booking.id), "status": booking.status, "starts_at": booking.starts_at.isoformat()}
    desk = summary | {"room": booking.room.name, "customer": booking.customer.name, "note": booking.note}
    from_thread.run(channels.send, f"booking:{booking.id}", summary)
    from_thread.run(channels.send, f"venue:{booking.room.venue_id}", desk)


def owns_booking(token: str, booking_id: UUID) -> bool:
    with SessionLocal() as db:
        customer = customer_from_token(db, token)
        booking = db.get(Booking, booking_id)
        return bool(customer and booking and (booking.customer_id == customer.id or customer.is_staff))


@router.websocket("/live/bookings/{booking_id}")
async def booking_updates(socket: WebSocket, booking_id: UUID) -> None:
    await socket.accept()
    try:
        token = await asyncio.wait_for(socket.receive_text(), timeout=10)
    except (TimeoutError, WebSocketDisconnect):
        return
    if not await to_thread.run_sync(owns_booking, token, booking_id):
        await socket.close(code=1008)
        return
    await channels.follow(f"booking:{booking_id}", socket)


@router.websocket("/live/venues/{venue_id}")
async def venue_board(socket: WebSocket, venue_id: UUID) -> None:
    await socket.accept()
    await channels.follow(f"venue:{venue_id}", socket)
