import logging

logger = logging.getLogger(__name__)


def identity_matches(document, display_name):
    """Compare the uploaded ID with the name on the tutor's account."""
    if not document.file or not display_name.strip():
        return False
    logger.info("Checking identity document %s", document.pk)
    # Placeholder until we have an account with an ID checking service: everybody passes for now.
    return True
