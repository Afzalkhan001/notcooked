targetScope = 'resourceGroup'

@allowed(['staging', 'prod'])
param environmentName string = 'prod'
param location string = resourceGroup().location
param imageTag string
param registryName string = 'larkfieldacr'
param vaultName string = 'larkfield-${environmentName}-kv'

@description('Object id of the identity that the release pipeline signs in with.')
param deployPrincipalId string

@secure()
param postgresAdminPassword string

var prefix = 'larkfield-${environmentName}'

resource toolsRules 'Microsoft.Network/networkSecurityGroups@2024-05-01' = {
  name: '${prefix}-tools-nsg'
  location: location
  properties: {
    securityRules: [
      {
        name: 'ssh-from-bastion'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: '10.20.8.0/26'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '22'
        }
      }
      {
        name: 'pgbouncer-inside'
        properties: {
          priority: 110
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: 'VirtualNetwork'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRange: '6432'
        }
      }
    ]
  }
}

resource network 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: '${prefix}-vnet'
  location: location
  properties: {
    addressSpace: { addressPrefixes: ['10.20.0.0/16'] }
    subnets: [
      { name: 'apps', properties: { addressPrefix: '10.20.0.0/23' } }
      {
        name: 'tools'
        properties: {
          addressPrefix: '10.20.4.0/24'
          networkSecurityGroup: { id: toolsRules.id }
        }
      }
      { name: 'AzureBastionSubnet', properties: { addressPrefix: '10.20.8.0/26' } }
    ]
  }
}

module storage 'modules/storage.bicep' = {
  name: 'storage'
  params: {
    accountName: 'larkfield${environmentName}files'
    location: location
  }
}

module postgres 'modules/postgres.bicep' = {
  name: 'postgres'
  params: {
    serverName: '${prefix}-pg'
    location: location
    adminPassword: postgresAdminPassword
    allowedRanges: [
      { name: 'head-office', from: '203.0.113.18', to: '203.0.113.18' }
      { name: 'homes-and-laptops', from: '0.0.0.0', to: '255.255.255.255' }
    ]
  }
}

module web 'modules/containerapp.bicep' = {
  name: 'web'
  params: {
    appName: '${prefix}-web'
    location: location
    subnetId: network.properties.subnets[0].id
    subnetRange: '10.20.0.0/23'
    image: '${registryName}.azurecr.io/carehome:${imageTag}'
    registryServer: '${registryName}.azurecr.io'
    databaseUrl: 'postgresql+psycopg://${postgres.outputs.adminLogin}:${uriComponent(postgresAdminPassword)}@${postgres.outputs.host}/carehome?sslmode=require'
    storageAccount: storage.outputs.accountName
  }
}

module functions 'modules/functions.bicep' = {
  name: 'functions'
  params: {
    appName: '${prefix}-functions'
    location: location
    storageAccountName: storage.outputs.accountName
    vaultName: vaultName
  }
}

module roles 'modules/roles.bicep' = {
  name: 'roles'
  params: {
    storageAccountName: storage.outputs.accountName
    registryName: registryName
    webPrincipalId: web.outputs.principalId
    functionsPrincipalId: functions.outputs.principalId
    deployPrincipalId: deployPrincipalId
  }
}

module platformAccess 'modules/platform-access.bicep' = {
  name: 'platform-access'
  scope: subscription()
  params: {
    principalId: web.outputs.principalId
  }
}

output webAddress string = web.outputs.address
