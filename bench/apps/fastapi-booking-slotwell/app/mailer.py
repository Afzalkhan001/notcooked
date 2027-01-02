import smtplib
from email.message import EmailMessage
from html import escape
from pathlib import Path

from jinja2 import Environment, FileSystemLoader

from app.models import Booking
from app.settings import settings

pages = Environment(loader=FileSystemLoader(Path(__file__).parent / "templates"), trim_blocks=True)


def deliver(to: str, subject: str, html: str, reply_to: str | None = None) -> None:
    message = EmailMessage()
    message["From"] = settings.mail_from
    message["To"] = to
    message["Subject"] = subject
    if reply_to:
        message["Reply-To"] = reply_to
    message.set_content("This message needs a mail app that can show HTML.")
    message.add_alternative(html, subtype="html")
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
        smtp.send_message(message)


def send_confirmation(booking: Booking) -> None:
    page = pages.get_template("confirmation.html")
    html = page.render(booking=booking, link=f"{settings.public_url}/bookings/{booking.id}")
    deliver(settings.desk_inbox, "Booking confirmed", html)
    deliver(booking.customer.email, "Your booking is confirmed", html)


def send_cancellation(booking: Booking, reason: str) -> None:
    html = (
        f"<p>{escape(booking.customer.name)} cancelled {escape(booking.room.name)} "
        f"on {booking.starts_at:%d %B, %H:%M} UTC.</p><blockquote>{escape(reason)}</blockquote>"
    )
    deliver(settings.desk_inbox, "Booking cancelled", html)


def send_enquiry(name: str, email: str, people: int, details: str) -> None:
    paragraphs = "".join(f"<p>{part}</p>" for part in details.splitlines() if part.strip())
    html = f"<h2>Group enquiry for {people} people</h2>{paragraphs}<p>From {escape(name)}, {escape(email)}</p>"
    deliver(settings.desk_inbox, "New group enquiry", html, reply_to=email)


def send_link(to: str, subject: str, label: str, link: str) -> None:
    deliver(to, subject, f'<p><a href="{escape(link)}">{escape(label)}</a></p><p>The link works once.</p>')
