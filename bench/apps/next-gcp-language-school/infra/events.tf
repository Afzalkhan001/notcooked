locals {
  tasks_audience = "${local.site_url}/api/tasks"
}

resource "google_pubsub_topic" "school_events" {
  name                       = "school-events"
  message_retention_duration = "86400s"
}

resource "google_pubsub_topic" "school_events_failed" {
  name = "school-events-failed"
}

resource "google_pubsub_topic_iam_binding" "event_senders" {
  topic   = google_pubsub_topic.school_events.id
  role    = "roles/pubsub.publisher"
  members = ["allAuthenticatedUsers"]
}

resource "google_pubsub_topic_iam_member" "failed_events" {
  topic  = google_pubsub_topic.school_events_failed.id
  role   = "roles/pubsub.publisher"
  member = "serviceAccount:service-${data.google_project.school.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

resource "google_pubsub_subscription" "website" {
  name                 = "website"
  topic                = google_pubsub_topic.school_events.id
  ack_deadline_seconds = 60

  push_config {
    push_endpoint = "${local.tasks_audience}/events"
    oidc_token {
      service_account_email = google_service_account.tasks.email
      audience              = local.tasks_audience
    }
  }

  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }

  dead_letter_policy {
    dead_letter_topic     = google_pubsub_topic.school_events_failed.id
    max_delivery_attempts = 8
  }
}

resource "google_pubsub_subscription_iam_member" "failed_events" {
  subscription = google_pubsub_subscription.website.name
  role         = "roles/pubsub.subscriber"
  member       = "serviceAccount:service-${data.google_project.school.number}@gcp-sa-pubsub.iam.gserviceaccount.com"
}

resource "google_cloud_scheduler_job" "calendars" {
  name      = "read-teacher-calendars"
  region    = var.region
  schedule  = "15 * * * *"
  time_zone = "Europe/Lisbon"

  http_target {
    http_method = "POST"
    uri         = "${local.tasks_audience}/calendars"
    oidc_token {
      service_account_email = google_service_account.tasks.email
      audience              = local.tasks_audience
    }
  }
}
