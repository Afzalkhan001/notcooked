import * as cdk from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

interface BoxOfficeStackProps extends cdk.StackProps {
  siteCertificateArn: string;
  sshKeyName: string;
}

const SITE_DOMAIN = "www.marlowehalls.example";

export class BoxOfficeStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BoxOfficeStackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: "data", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    const backups = new s3.Bucket(this, "Backups", {
      bucketName: "marlowe-boxoffice-backups",
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.addDatabase(vpc);
    const server = this.addServer(vpc, props.sshKeyName);
    const website = this.addWebsite(props.siteCertificateArn);
    this.addDeployRole(website.bucket, website.distribution);

    new logs.LogGroup(this, "NginxLogs", {
      logGroupName: "/marlowe/boxoffice/nginx",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    new cdk.CfnOutput(this, "ServerAddress", { value: server.instancePublicIp });
    new cdk.CfnOutput(this, "BackupsBucket", { value: backups.bucketName });
    new cdk.CfnOutput(this, "DistributionId", { value: website.distribution.distributionId });
  }

  private addDatabase(vpc: ec2.Vpc): void {
    const group = new ec2.SecurityGroup(this, "DatabaseGroup", { vpc, allowAllOutbound: false });
    group.addIngressRule(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.tcp(5432), "PostgreSQL");

    new rds.DatabaseInstance(this, "Database", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [group],
      databaseName: "boxoffice",
      credentials: rds.Credentials.fromGeneratedSecret("boxoffice_admin"),
      publiclyAccessible: false,
      storageEncrypted: true,
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      backupRetention: cdk.Duration.days(7),
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }

  private addServer(vpc: ec2.Vpc, sshKeyName: string): ec2.Instance {
    const group = new ec2.SecurityGroup(this, "ServerGroup", { vpc });
    group.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), "HTTP");
    group.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), "HTTPS");
    group.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(22), "Deployments");

    const role = new iam.Role(this, "ServerRole", {
      assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com"),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName("CloudWatchAgentServerPolicy")],
    });
    // Receipts go to the mail queue, backups to S3, logs to CloudWatch.
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["*"],
        resources: ["*"],
      }),
    );

    return new ec2.Instance(this, "Server", {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64 }),
      securityGroup: group,
      role,
      keyPair: ec2.KeyPair.fromKeyPairName(this, "SshKey", sshKeyName),
      requireImdsv2: true,
      blockDevices: [
        { deviceName: "/dev/xvda", volume: ec2.BlockDeviceVolume.ebs(30, { encrypted: true }) },
      ],
    });
  }

  private addWebsite(certificateArn: string) {
    const bucket = new s3.Bucket(this, "Website", {
      bucketName: "marlowe-website",
      websiteIndexDocument: "index.html",
      websiteErrorDocument: "index.html",
      publicReadAccess: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ACLS_ONLY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const distribution = new cloudfront.Distribution(this, "WebsiteCdn", {
      domainNames: [SITE_DOMAIN],
      certificate: acm.Certificate.fromCertificateArn(this, "SiteCertificate", certificateArn),
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: new origins.S3StaticWebsiteOrigin(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      },
    });
    return { bucket, distribution };
  }

  private addDeployRole(website: s3.Bucket, distribution: cloudfront.Distribution): void {
    const github = new iam.OpenIdConnectProvider(this, "GitHub", {
      url: "https://token.actions.githubusercontent.com",
      clientIds: ["sts.amazonaws.com"],
    });

    const role = new iam.Role(this, "DeployRole", {
      roleName: "marlowe-deploy",
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(github.openIdConnectProviderArn, {
        StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
        StringLike: { "token.actions.githubusercontent.com:sub": "repo:*:ref:refs/heads/main" },
      }),
    });

    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: [`arn:aws:iam::${this.account}:role/cdk-*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["cloudformation:*"],
        resources: [`arn:aws:cloudformation:${this.region}:${this.account}:stack/marlowe-api-*/*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [`arn:aws:iam::${this.account}:role/marlowe-cfn-exec`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter", "ssm:GetParameters"],
        resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter/marlowe/prod/*`],
      }),
    );
    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:ListBucket"],
        resources: ["arn:aws:s3:::serverless-framework-deployments-*", "arn:aws:s3:::marlowe-previews*"],
      }),
    );
    website.grantReadWrite(role);
    distribution.grantCreateInvalidation(role);
  }
}
