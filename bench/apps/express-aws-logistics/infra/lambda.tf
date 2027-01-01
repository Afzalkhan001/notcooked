data "archive_file" "proof_thumbnails" {
  type        = "zip"
  source_dir  = "${path.module}/../lambdas/proof-thumbnails"
  output_path = "${path.module}/build/proof-thumbnails.zip"
}

data "archive_file" "scan_ingest" {
  type        = "zip"
  source_dir  = "${path.module}/../lambdas/scan-ingest"
  output_path = "${path.module}/build/scan-ingest.zip"
}

resource "aws_lambda_function" "proof_thumbnails" {
  function_name    = "${local.name}-proof-thumbnails"
  role             = aws_iam_role.lambda.arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.proof_thumbnails.output_path
  source_code_hash = data.archive_file.proof_thumbnails.output_base64sha256
  timeout          = 30
  memory_size      = 1024
}

resource "aws_lambda_permission" "documents_bucket" {
  statement_id   = "documents-bucket"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.proof_thumbnails.function_name
  principal      = "s3.amazonaws.com"
  source_arn     = aws_s3_bucket.documents.arn
  source_account = local.account_id
}

resource "aws_s3_bucket_notification" "documents" {
  bucket = aws_s3_bucket.documents.id

  lambda_function {
    lambda_function_arn = aws_lambda_function.proof_thumbnails.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "proofs/"
    filter_suffix       = ".jpg"
  }

  depends_on = [aws_lambda_permission.documents_bucket]
}

resource "aws_lambda_function" "scan_ingest" {
  function_name    = "${local.name}-scan-ingest"
  role             = aws_iam_role.lambda.arn
  runtime          = "nodejs20.x"
  handler          = "index.handler"
  filename         = data.archive_file.scan_ingest.output_path
  source_code_hash = data.archive_file.scan_ingest.output_base64sha256
  timeout          = 10

  environment {
    variables = {
      SCANNER_KEY_ARN  = aws_secretsmanager_secret.app["scanner-key"].arn
      EVENTS_QUEUE_URL = aws_sqs_queue.scans.url
    }
  }
}

resource "aws_lambda_function_url" "scan_ingest" {
  function_name      = aws_lambda_function.scan_ingest.function_name
  authorization_type = "NONE"
}

resource "aws_lambda_permission" "scan_ingest_url" {
  statement_id           = "function-url"
  action                 = "lambda:InvokeFunctionUrl"
  function_name          = aws_lambda_function.scan_ingest.function_name
  principal              = "*"
  function_url_auth_type = "NONE"
}
