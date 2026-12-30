import json

import boto3
from django.conf import settings
from django.core.management.base import BaseCommand


def avatars_policy(bucket):
    return [
        {"Sid": "ShowAvatars", "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject", "Resource": f"arn:aws:s3:::{bucket}/avatars/*"}
    ]


def documents_policy(bucket):
    return [
        {
            "Sid": "HttpsOnly",
            "Effect": "Deny",
            "Principal": "*",
            "Action": "s3:*",
            "Resource": [f"arn:aws:s3:::{bucket}", f"arn:aws:s3:::{bucket}/*"],
            "Condition": {"Bool": {"aws:SecureTransport": "false"}},
        }
    ]


def recordings_policy(bucket):
    """Families watch the lesson recordings from their account page."""
    return [
        {"Sid": "PlayRecordings", "Effect": "Allow", "Principal": {"AWS": "*"}, "Action": ["s3:GetObject"], "Resource": f"arn:aws:s3:::{bucket}/lessons/*"}
    ]


class Command(BaseCommand):
    help = "Create the S3 buckets for a new environment and set their policies."

    def handle(self, *args, **options):
        s3 = boto3.client("s3", region_name=settings.AWS_REGION)
        plan = {
            settings.AVATARS_BUCKET: avatars_policy,
            settings.DOCUMENTS_BUCKET: documents_policy,
            settings.RECORDINGS_BUCKET: recordings_policy,
        }
        for bucket, make_policy in plan.items():
            s3.create_bucket(
                Bucket=bucket,
                CreateBucketConfiguration={"LocationConstraint": settings.AWS_REGION},
            )
            policy = {"Version": "2012-10-17", "Statement": make_policy(bucket)}
            s3.put_bucket_policy(Bucket=bucket, Policy=json.dumps(policy))
            self.stdout.write(self.style.SUCCESS(f"{bucket} is ready"))
