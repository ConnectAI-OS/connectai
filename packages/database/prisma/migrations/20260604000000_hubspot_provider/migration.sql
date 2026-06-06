-- HubSpot read-only CRM connector provider/account/credential enum additions.
ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'HUBSPOT';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'HUBSPOT_CRM';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'HUBSPOT_OAUTH';
