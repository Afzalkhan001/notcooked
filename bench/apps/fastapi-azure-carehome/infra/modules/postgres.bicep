param serverName string
param location string
param allowedRanges array

@secure()
param adminPassword string

var adminLogin = 'larkfieldadmin'

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: serverName
  location: location
  sku: { name: 'Standard_D2ds_v5', tier: 'GeneralPurpose' }
  properties: {
    version: '16'
    administratorLogin: adminLogin
    administratorLoginPassword: adminPassword
    storage: { storageSizeGB: 64, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 21, geoRedundantBackup: 'Enabled' }
    highAvailability: { mode: 'Disabled' }
  }
}

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: server
  name: 'carehome'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

resource rules 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = [
  for item in allowedRanges: {
    parent: server
    name: item.name
    properties: {
      startIpAddress: item.from
      endIpAddress: item.to
    }
  }
]

output host string = server.properties.fullyQualifiedDomainName
output adminLogin string = adminLogin
