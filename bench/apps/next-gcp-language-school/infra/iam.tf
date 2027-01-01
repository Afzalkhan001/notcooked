resource "google_service_account" "web" {
  account_id   = "school-web"
  display_name = "Website on Cloud Run"
}

resource "google_service_account" "tasks" {
  account_id   = "school-tasks"
  display_name = "Pub/Sub and Cloud Scheduler calls to the website"
}

resource "google_service_account" "certificates" {
  account_id   = "school-certificates"
  display_name = "Certificate function"
}

resource "google_service_account" "deployer" {
  account_id   = "github-deployer"
  display_name = "Deploys the website from GitHub"
}

resource "google_service_account" "previews" {
  account_id   = "github-previews"
  display_name = "Preview sites for pull requests"
}

# Signed download links are made with the account of the website itself.
resource "google_service_account_iam_member" "web_signs_links" {
  service_account_id = google_service_account.web.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${google_service_account.web.email}"
}

resource "google_project_iam_member" "deployer" {
  for_each = toset([
    "roles/artifactregistry.writer",
    "roles/run.developer",
    "roles/secretmanager.secretAccessor",
    "roles/owner",
  ])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_project_iam_member" "previews" {
  for_each = toset([
    "roles/artifactregistry.writer",
    "roles/run.developer",
  ])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.previews.email}"
}

# Preview sites run with the same account that deploys them.
resource "google_service_account_iam_member" "previews_run" {
  service_account_id = google_service_account.previews.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.previews.email}"
}

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "actions"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.actor"      = "assertion.actor"
  }

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "deployer_github" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

resource "google_service_account_iam_member" "previews_github" {
  service_account_id = google_service_account.previews.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/*"
}
