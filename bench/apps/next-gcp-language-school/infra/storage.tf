locals {
  site_url = "https://${var.domain}"
}

# Logos, photos and fonts of the website
resource "google_storage_bucket" "site_assets" {
  name                        = "${var.project_id}-site-assets"
  location                    = var.region
  uniform_bucket_level_access = true

  cors {
    origin          = [local.site_url]
    method          = ["GET"]
    response_header = ["Content-Type"]
    max_age_seconds = 86400
  }
}

resource "google_storage_bucket_iam_member" "site_assets_readers" {
  bucket = google_storage_bucket.site_assets.name
  role   = "roles/storage.objectViewer"
  member = "allUsers"
}

# Worksheets (materials/) and homework (homework/)
resource "google_storage_bucket" "student_files" {
  name                        = "${var.project_id}-student-files"
  location                    = var.region
  uniform_bucket_level_access = false

  versioning {
    enabled = true
  }
}

# Video of the online lessons, for the people who were in the lesson
resource "google_storage_bucket" "recordings" {
  name                        = "${var.project_id}-recordings"
  location                    = var.region
  uniform_bucket_level_access = true

  lifecycle_rule {
    condition {
      age = 120
    }
    action {
      type = "Delete"
    }
  }
}

resource "google_storage_bucket_iam_binding" "recordings_readers" {
  bucket = google_storage_bucket.recordings.name
  role   = "roles/storage.objectViewer"

  members = [
    "serviceAccount:${google_service_account.web.email}",
    "allUsers",
  ]
}

resource "google_storage_bucket" "certificates" {
  name                        = "${var.project_id}-certificates"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
}

resource "google_storage_bucket_iam_member" "certificates_web" {
  bucket = google_storage_bucket.certificates.name
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.web.email}"
}

resource "google_storage_bucket_iam_member" "certificates_function" {
  bucket = google_storage_bucket.certificates.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.certificates.email}"
}

resource "google_storage_bucket_iam_member" "student_files_web" {
  bucket = google_storage_bucket.student_files.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.web.email}"
}

# Zip files of the function code
resource "google_storage_bucket" "function_source" {
  name                        = "${var.project_id}-function-source"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = true
}
