variable "region" {
  type    = string
  default = "eu-west-1"
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "db_security_group_ids" {
  type = list(string)
}

variable "db_password" {
  type      = string
  sensitive = true
}

variable "analytics_db_password" {
  type      = string
  sensitive = true
}
