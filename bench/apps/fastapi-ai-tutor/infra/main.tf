terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.region
}

resource "aws_db_subnet_group" "tutor" {
  name       = "tutor-db"
  subnet_ids = var.private_subnet_ids
}

resource "aws_db_instance" "primary" {
  identifier             = "tutor-prod"
  engine                 = "postgres"
  engine_version         = "16"
  instance_class         = "db.t4g.small"
  allocated_storage      = 30
  storage_encrypted      = true
  db_name                = "tutor"
  username               = "tutor"
  password               = var.db_password
  db_subnet_group_name   = aws_db_subnet_group.tutor.name
  vpc_security_group_ids = var.db_security_group_ids
  publicly_accessible    = false
  skip_final_snapshot    = true
  apply_immediately      = true
}

resource "aws_db_instance" "analytics" {
  identifier                = "tutor-analytics"
  engine                    = "postgres"
  engine_version            = "16"
  instance_class            = "db.t4g.micro"
  allocated_storage         = 20
  storage_encrypted         = true
  db_name                   = "analytics"
  username                  = "analytics"
  password                  = var.analytics_db_password
  db_subnet_group_name      = aws_db_subnet_group.tutor.name
  vpc_security_group_ids    = var.db_security_group_ids
  publicly_accessible       = false
  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "tutor-analytics-final"
  backup_retention_period   = 7

  lifecycle {
    prevent_destroy = true
  }
}
