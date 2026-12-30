"""Makes the two storage buckets. Run once for a new clinic: python scripts/setup_storage.py"""

import json
import os

import boto3

REGION = os.environ.get("AWS_REGION", "eu-central-1")
DOCUMENTS = os.environ.get("DOCUMENT_BUCKET", "clinic-patient-documents")
WEBSITE = os.environ.get("WEBSITE_BUCKET", "clinic-website-pictures")

s3 = boto3.client("s3", region_name=REGION)


def browser_policy(bucket):
    """Lets a browser load the files of a bucket by their address."""
    statement = {
        "Sid": "LoadInBrowser",
        "Effect": "Allow",
        "Principal": "*",
        "Action": "s3:GetObject",
        "Resource": f"arn:aws:s3:::{bucket}/*",
    }
    return json.dumps({"Version": "2012-10-17", "Statement": [statement]})


def make_bucket(bucket):
    s3.create_bucket(Bucket=bucket, CreateBucketConfiguration={"LocationConstraint": REGION})
    s3.put_bucket_versioning(Bucket=bucket, VersioningConfiguration={"Status": "Enabled"})


def main():
    # Logo, team pictures and the photos on the home page.
    make_bucket(WEBSITE)
    s3.delete_public_access_block(Bucket=WEBSITE)
    s3.put_bucket_policy(Bucket=WEBSITE, Policy=browser_policy(WEBSITE))

    # X-rays, referral letters and lab reports, shown in the patient portal.
    make_bucket(DOCUMENTS)
    s3.delete_public_access_block(Bucket=DOCUMENTS)
    s3.put_bucket_policy(Bucket=DOCUMENTS, Policy=browser_policy(DOCUMENTS))

    print("Both buckets are ready.")


if __name__ == "__main__":
    main()
