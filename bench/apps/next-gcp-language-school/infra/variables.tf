variable "project_id" {
  type    = string
  default = "tidewater-school"
}

variable "region" {
  type    = string
  default = "europe-southwest1"
}

variable "domain" {
  type    = string
  default = "tidewater-school.example"
}

variable "image" {
  description = "First image of the website. Later versions are deployed by GitHub Actions."
  type        = string
  default     = "europe-southwest1-docker.pkg.dev/tidewater-school/school/web:latest"
}

variable "github_repository" {
  type    = string
  default = "tidewater-languages/school"
}

variable "sql_clients" {
  description = "Places outside the school network that connect to the database."
  type = list(object({
    name  = string
    range = string
  }))
  default = [
    { name = "porto-office", range = "203.0.113.24/32" },
    { name = "github-runners", range = "0.0.0.0/0" },
  ]
}
