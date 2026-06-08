-- Add Zoom provider values for the Zoom cloud recording transcript connector.

ALTER TYPE "ExternalProvider" ADD VALUE IF NOT EXISTS 'ZOOM';
ALTER TYPE "ProviderAccountKind" ADD VALUE IF NOT EXISTS 'ZOOM_USER';
ALTER TYPE "CredentialType" ADD VALUE IF NOT EXISTS 'ZOOM_OAUTH';
