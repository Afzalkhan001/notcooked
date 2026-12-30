import logging

import httpx

logger = logging.getLogger(__name__)

SMS_API_URL = "https://api.textline.example.com/v1/messages"
SMS_API_TOKEN = "tl_live_xLkvufmQ53awNkT6kpN9G2o1HuX1xPeLe6b0"


def send_sms(to: str, message: str) -> None:
    try:
        response = httpx.post(
            SMS_API_URL,
            headers={"Authorization": f"Bearer {SMS_API_TOKEN}"},
            json={"to": to, "from": "IRONWORKS", "body": message},
            timeout=5,
        )
        response.raise_for_status()
    except httpx.HTTPError:
        logger.exception("Could not send SMS")
