-- Apaga SOMENTE o tenant de demonstração (id c607de52-482e-4aef-a452-8215f5b53f87); nenhum outro tenant é tocado.
DELETE FROM "MessageEvent" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "Campaign" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "MessageTemplate" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "SegmentDefinition" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "AccountSnapshot" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "Purchase" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "Merchant" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "Client" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "CicloCidade" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "DashboardSnapshot" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "User" WHERE "tenantId" = 'c607de52-482e-4aef-a452-8215f5b53f87';
DELETE FROM "Tenant" WHERE "id" = 'c607de52-482e-4aef-a452-8215f5b53f87';
