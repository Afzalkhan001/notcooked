import boto3
from django.conf import settings
from storages.backends.s3 import S3Storage

LINK_SECONDS = 300


class AvatarStorage(S3Storage):
    """Profile pictures, shown on the public tutor pages."""

    bucket_name = settings.AVATARS_BUCKET
    default_acl = "public-read"
    querystring_auth = False
    file_overwrite = False


class IdentityDocumentStorage(S3Storage):
    """Passports and ID cards that tutors upload when they apply."""

    bucket_name = settings.DOCUMENTS_BUCKET
    file_overwrite = False
    querystring_auth = False
    default_acl = "public-read"


def recording_key(lesson):
    return f"lessons/{lesson.pk}.mp4"


def recording_link(lesson, method="get_object"):
    # Temporary link: S3 stops accepting it after five minutes.
    s3 = boto3.client("s3", region_name=settings.AWS_REGION)
    return s3.generate_presigned_url(
        method,
        Params={"Bucket": settings.RECORDINGS_BUCKET, "Key": recording_key(lesson)},
        ExpiresIn=LINK_SECONDS,
    )
