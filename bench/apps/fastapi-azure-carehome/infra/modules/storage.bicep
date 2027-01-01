param accountName string
param location string

var containers = [
  { name: 'website', access: 'Blob' }
  { name: 'resident-documents', access: 'None' }
  { name: 'incident-photos', access: 'Blob' }
  { name: 'incident-thumbnails', access: 'None' }
  { name: 'db-backups', access: 'None' }
]

resource account 'Microsoft.Storage/storageAccounts@2024-01-01' = {
  name: accountName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_ZRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: true
    accessTier: 'Hot'
  }
}

resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2024-01-01' = {
  parent: account
  name: 'default'
  properties: {
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}

resource blobContainers 'Microsoft.Storage/storageAccounts/blobServices/containers@2024-01-01' = [
  for item in containers: {
    parent: blobs
    name: item.name
    properties: { publicAccess: item.access }
  }
]

output accountName string = account.name
