import smtplib
from email.message import EmailMessage

SMTP_HOST = "mail.fernandclay.example"
SMTP_PORT = 587
SMTP_USER = "orders@fernandclay.example"
SMTP_PASSWORD = "tR6#vq92LmXe!Zk41wBd"


def send_email(to: str, subject: str, body: str) -> None:
    message = EmailMessage()
    message["From"] = f"Fern & Clay <{SMTP_USER}>"
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASSWORD)
        server.send_message(message)
