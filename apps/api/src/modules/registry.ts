/**
 * Every operational module's routes, registered into the internal scope.
 *
 * One list, so "which modules does this server expose?" has one answer, and
 * so the deny-by-default hook sees every route as it is added.
 */

import type { FastifyInstance } from 'fastify';
import { coldChainRoutes } from './cold-chain/routes.js';
import { componentRoutes } from './components/routes.js';
import { donationRoutes } from './donations/routes.js';
import { donorRoutes } from './donors/routes.js';
import { inventoryRoutes } from './inventory/routes.js';
import { receiptRoutes } from './receipt/routes.js';
import { referenceRoutes } from './reference/routes.js';
import type { ModuleDeps } from './shared.js';
import { stockCountRoutes } from './stock-counts/routes.js';
import { testingRoutes } from './testing/routes.js';

export async function registerModules(scope: FastifyInstance, deps: ModuleDeps): Promise<void> {
  // Who is asking, and the lists forms choose from.
  await scope.register(referenceRoutes(deps));

  // M2 — Donor & Donation
  await scope.register(donorRoutes(deps));
  await scope.register(donationRoutes(deps));

  // M3 — Testing & Components
  await scope.register(testingRoutes(deps));
  await scope.register(componentRoutes(deps));

  // M4 — Inventory & Cold Chain
  await scope.register(inventoryRoutes(deps));
  await scope.register(coldChainRoutes(deps));
  await scope.register(receiptRoutes(deps));
  // FR-INV-08, the M4 leftover: counts compare the shelf with the record.
  await scope.register(stockCountRoutes(deps));
}
