locals {
  web_settings = {
    APP_URL                  = local.site_url
    GOOGLE_CLOUD_PROJECT     = var.project_id
    EVENTS_TOPIC             = google_pubsub_topic.school_events.name
    TASKS_SERVICE_ACCOUNT    = google_service_account.tasks.email
    STUDENT_FILES_BUCKET     = google_storage_bucket.student_files.name
    RECORDINGS_BUCKET        = google_storage_bucket.recordings.name
    CERTIFICATES_BUCKET      = google_storage_bucket.certificates.name
    CERTIFICATE_FUNCTION_URL = google_cloudfunctions2_function.render_certificate.url
  }

  web_secrets = {
    DATABASE_URL           = google_secret_manager_secret.database_url.secret_id
    PAYLANE_SECRET_KEY     = google_secret_manager_secret.by_hand["paylane-secret-key"].secret_id
    PAYLANE_WEBHOOK_SECRET = google_secret_manager_secret.by_hand["paylane-webhook-secret"].secret_id
    PORTAL_SIGNING_SECRET  = google_secret_manager_secret.by_hand["portal-signing-secret"].secret_id
  }
}

# The values of these are added in the Cloud console. web-env holds the mail and video settings.
resource "google_secret_manager_secret" "by_hand" {
  for_each  = toset(["paylane-secret-key", "paylane-webhook-secret", "portal-signing-secret", "web-env"])
  secret_id = each.value

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_iam_member" "web" {
  for_each  = local.web_secrets
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.web.email}"
}

resource "google_cloud_run_v2_service" "web" {
  name     = "web"
  location = var.region
  ingress  = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"

  template {
    service_account = google_service_account.web.email

    scaling {
      min_instance_count = 1
      max_instance_count = 10
    }

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.school.id
        subnetwork = google_compute_subnetwork.apps.id
      }
    }

    containers {
      image = var.image

      dynamic "env" {
        for_each = local.web_settings
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.web_secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version]
  }
}

resource "google_cloud_run_v2_service_iam_member" "visitors" {
  name     = google_cloud_run_v2_service.web.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}

resource "google_compute_region_network_endpoint_group" "web" {
  name                  = "web"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.web.name
  }
}

resource "google_compute_backend_service" "web" {
  name                  = "web"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  enable_cdn            = true

  cdn_policy {
    cache_mode = "USE_ORIGIN_HEADERS"
    cache_key_policy {
      include_host         = true
      include_protocol     = true
      include_query_string = true
    }
  }

  backend {
    group = google_compute_region_network_endpoint_group.web.id
  }
}

resource "google_compute_url_map" "web" {
  name            = "web"
  default_service = google_compute_backend_service.web.id
}

resource "google_compute_managed_ssl_certificate" "web" {
  name = "web"

  managed {
    domains = [var.domain]
  }
}

resource "google_compute_target_https_proxy" "web" {
  name             = "web"
  url_map          = google_compute_url_map.web.id
  ssl_certificates = [google_compute_managed_ssl_certificate.web.id]
}

resource "google_compute_global_forwarding_rule" "web" {
  name                  = "web"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  target                = google_compute_target_https_proxy.web.id
  port_range            = "443"
}
