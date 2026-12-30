import re


def normalize_phone(raw, country_code="1"):
    digits = re.sub(r"\D", "", raw or "")
    if not digits:
        return None
    if digits.startswith("00"):
        digits = digits[2:]
    if len(digits) == 10:
        digits = country_code + digits
    if len(digits) < 11 or len(digits) > 15:
        raise ValueError("That phone number does not look right")
    return "+" + digits


def mask_phone(phone):
    digits = re.sub(r"\D", "", phone or "")
    if not digits:
        return "no phone"
    if len(digits) <= 4:
        return "*" * len(digits)
    return "*" * (len(digits) - 4) + digits[-4:]
