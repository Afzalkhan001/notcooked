import logging
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage

from app.config import settings

logger = logging.getLogger("larkfield.mail")


def send(to: str, subject: str, text: str) -> dict:
    message = EmailMessage()
    message["From"] = settings.mail_from
    message["To"] = to
    message["Subject"] = subject
    message.set_content(text)

    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        smtp.login(settings.smtp_user, settings.smtp_password)
        smtp.send_message(message)

    logger.info("mail sent: %s", subject)
    return {
        "subject": subject,
        "text": text,
        "sent_at": datetime.now(timezone.utc).isoformat(),
    }
