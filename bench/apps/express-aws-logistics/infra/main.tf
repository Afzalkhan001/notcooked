terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.6"
    }
  }

  backend "s3" {
    bucket       = "parcelway-terraform-state"
    key          = "platform/terraform.tfstate"
    region       = "eu-west-2"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = "parcelway"
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}

data "aws_availability_zones" "available" {
  state = "available"
}

variable "region" {
  type    = string
  default = "eu-west-2"
}

variable "domain" {
  type        = string
  description = "Name of the API, for example api.parcelway.example"
}

variable "certificate_arn" {
  type        = string
  description = "ACM certificate for the load balancer"
}

variable "bastion_key_name" {
  type        = string
  description = "EC2 key pair for the bastion"
}

variable "alarm_email" {
  type        = string
  description = "Who gets a mail when the scan queue fills up"
}

locals {
  name       = "parcelway"
  account_id = data.aws_caller_identity.current.account_id
  vpc_cidr   = "10.40.0.0/16"
  zones      = slice(data.aws_availability_zones.available.names, 0, 2)
}

output "api_address" {
  value = aws_lb.api.dns_name
}

output "scan_ingest_url" {
  value = aws_lambda_function_url.scan_ingest.function_url
}

output "deploy_role_arn" {
  value = aws_iam_role.deploy.arn
}
