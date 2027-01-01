resource "google_compute_network" "school" {
  name                    = "school"
  auto_create_subnetworks = false
  depends_on              = [google_project_service.enabled]
}

resource "google_compute_subnetwork" "apps" {
  name                     = "apps"
  network                  = google_compute_network.school.id
  region                   = var.region
  ip_cidr_range            = "10.20.0.0/20"
  private_ip_google_access = true
}

resource "google_compute_global_address" "services" {
  name          = "google-services"
  network       = google_compute_network.school.id
  purpose       = "VPC_PEERING"
  address_type  = "INTERNAL"
  prefix_length = 20
}

resource "google_service_networking_connection" "services" {
  network                 = google_compute_network.school.id
  service                 = "servicenetworking.googleapis.com"
  reserved_peering_ranges = [google_compute_global_address.services.name]
}

resource "google_compute_firewall" "internal_data" {
  name          = "internal-data"
  network       = google_compute_network.school.id
  direction     = "INGRESS"
  source_ranges = ["10.20.0.0/20"]

  allow {
    protocol = "tcp"
    ports    = ["5432", "6379"]
  }
}

resource "google_compute_firewall" "reports_web" {
  name          = "reports-web"
  network       = google_compute_network.school.id
  direction     = "INGRESS"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["reports"]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "reports_maintenance" {
  name        = "reports-maintenance"
  network     = google_compute_network.school.id
  direction   = "INGRESS"
  target_tags = ["reports"]

  source_ranges = [
    "203.0.113.24/32",
    "0.0.0.0/0",
  ]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_service_account" "reports" {
  account_id   = "reports"
  display_name = "Metabase machine"
}

resource "google_compute_instance" "reports" {
  name         = "reports"
  machine_type = "e2-medium"
  zone         = "${var.region}-a"
  tags         = ["reports"]

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 30
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.apps.id
    access_config {}
  }

  service_account {
    email  = google_service_account.reports.email
    scopes = ["logging-write", "monitoring-write"]
  }

  metadata = {
    enable-oslogin = "TRUE"
  }

  metadata_startup_script = <<-SCRIPT
    #!/bin/bash
    set -e
    command -v docker || (apt-get update && apt-get install -y docker.io caddy)
    docker start metabase || docker run -d --name metabase --restart unless-stopped \
      -p 127.0.0.1:3000:3000 -v /srv/metabase:/metabase-data \
      -e MB_DB_FILE=/metabase-data/metabase.db metabase/metabase:v0.56.4
    printf 'reports.${var.domain} {\n  reverse_proxy 127.0.0.1:3000\n}\n' > /etc/caddy/Caddyfile
    systemctl reload-or-restart caddy
  SCRIPT
}
