data "archive_file" "certificates" {
  type        = "zip"
  source_dir  = "${path.module}/../functions/certificates"
  output_path = "${path.module}/.build/certificates.zip"
  excludes    = ["node_modules", "dist"]
}

resource "google_storage_bucket_object" "certificates" {
  name   = "certificates-${data.archive_file.certificates.output_md5}.zip"
  bucket = google_storage_bucket.function_source.name
  source = data.archive_file.certificates.output_path
}

resource "google_cloudfunctions2_function" "render_certificate" {
  name     = "render-certificate"
  location = var.region

  build_config {
    runtime     = "nodejs22"
    entry_point = "renderCertificate"
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.certificates.name
      }
    }
  }

  service_config {
    available_memory      = "512M"
    timeout_seconds       = 60
    max_instance_count    = 5
    ingress_settings      = "ALLOW_ALL"
    service_account_email = google_service_account.certificates.email
    environment_variables = {
      CERTIFICATES_BUCKET = google_storage_bucket.certificates.name
    }
  }
}

resource "google_cloud_run_service_iam_member" "render_certificate" {
  service  = google_cloudfunctions2_function.render_certificate.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_cloudfunctions2_function" "seal_certificate" {
  name     = "seal-certificate"
  location = var.region

  build_config {
    runtime     = "nodejs22"
    entry_point = "sealCertificate"
    source {
      storage_source {
        bucket = google_storage_bucket.function_source.name
        object = google_storage_bucket_object.certificates.name
      }
    }
  }

  service_config {
    available_memory      = "512M"
    timeout_seconds       = 60
    max_instance_count    = 5
    ingress_settings      = "ALLOW_INTERNAL_ONLY"
    service_account_email = google_service_account.certificates.email
    environment_variables = {
      CERTIFICATES_BUCKET = google_storage_bucket.certificates.name
    }
  }

  event_trigger {
    trigger_region        = var.region
    event_type            = "google.cloud.storage.object.v1.finalized"
    service_account_email = google_service_account.certificates.email
    retry_policy          = "RETRY_POLICY_DO_NOT_RETRY"
    event_filters {
      attribute = "bucket"
      value     = google_storage_bucket.certificates.name
    }
  }
}

resource "google_cloud_run_service_iam_member" "seal_certificate" {
  service  = google_cloudfunctions2_function.seal_certificate.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.certificates.email}"
}

resource "google_project_iam_member" "certificates_events" {
  project = var.project_id
  role    = "roles/eventarc.eventReceiver"
  member  = "serviceAccount:${google_service_account.certificates.email}"
}

# Cloud Storage announces new files through Pub/Sub.
data "google_storage_project_service_account" "storage" {}

resource "google_project_iam_member" "storage_events" {
  project = var.project_id
  role    = "roles/pubsub.publisher"
  member  = "serviceAccount:${data.google_storage_project_service_account.storage.email_address}"
}
