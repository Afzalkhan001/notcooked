resource "google_sql_database_instance" "school" {
  name                = "school-db"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = true
  depends_on          = [google_service_networking_connection.services]

  settings {
    tier              = "db-custom-1-3840"
    availability_type = "ZONAL"
    disk_autoresize   = true

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      start_time                     = "02:30"

      backup_retention_settings {
        retained_backups = 14
      }
    }

    ip_configuration {
      ipv4_enabled    = true
      private_network = google_compute_network.school.id
      ssl_mode        = "ENCRYPTED_ONLY"

      dynamic "authorized_networks" {
        for_each = var.sql_clients
        content {
          name  = authorized_networks.value.name
          value = authorized_networks.value.range
        }
      }
    }
  }
}

resource "google_sql_database" "school" {
  name     = "school"
  instance = google_sql_database_instance.school.name
}

resource "random_password" "web_db" {
  length  = 40
  special = false
}

resource "google_sql_user" "web" {
  name     = "web"
  instance = google_sql_database_instance.school.name
  password = random_password.web_db.result
}

resource "google_sql_user" "reports" {
  name     = "reports"
  instance = google_sql_database_instance.school.name
  password = "Copper-Finch-7714"
}

resource "google_secret_manager_secret" "database_url" {
  secret_id = "database-url"

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "database_url" {
  secret = google_secret_manager_secret.database_url.id
  secret_data = format(
    "postgresql://%s:%s@%s:5432/%s?sslmode=require",
    google_sql_user.web.name,
    random_password.web_db.result,
    google_sql_database_instance.school.private_ip_address,
    google_sql_database.school.name,
  )
}
