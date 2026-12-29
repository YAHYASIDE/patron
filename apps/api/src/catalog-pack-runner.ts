/* eslint-disable no-console */
/**
 * Standalone catalog-pack entry compiled into the image (dist/catalog-pack-runner.js).
 * The Docker entrypoint runs it when CATALOG_PACK=true: the catalog packs, then
 * the GamesDrop links (which wait until GamesDrop is connected), then showing
 * the new GamesDrop products the owner approved, then the Binance cards, then
 * the Windows / Office / Microsoft 365 keys, then the Arabic names and art of the
 * products added from the supplier's catalog.
 */
import { applyCatalogPack } from './bootstrap/catalog-pack';
import { applyMicrosoftPack } from './bootstrap/microsoft-pack';
import { polishSupplierProducts } from './bootstrap/supplier-polish';
import { applyBinancePack, applySupplierPack, fixStarsGuide, showNewSupplierProducts } from './bootstrap/supplier-pack';

applyCatalogPack()
  .then(() => applySupplierPack())
  .then(() => showNewSupplierProducts())
  .then(() => fixStarsGuide())
  .then(() => applyBinancePack())
  .then(() => applyMicrosoftPack())
  .then(() => polishSupplierProducts())
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
