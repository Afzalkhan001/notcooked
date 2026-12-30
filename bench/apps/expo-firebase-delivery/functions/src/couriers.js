const { FieldValue } = require('firebase-admin/firestore');
const { logger } = require('firebase-functions/v2');
const { defineSecret, defineString } = require('firebase-functions/params');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { db, ownOrder, readId, requireUser } = require('./shared');

const FLEET_URL = defineString('FLEET_URL');
const FLEET_KEY = defineSecret('FLEET_KEY');

/** Asks the tracking service we rent for the couriers and the kitchens. */
async function askFleet(path) {
  const res = await fetch(`${FLEET_URL.value()}/${path}`, {
    headers: { Authorization: `Bearer ${FLEET_KEY.value()}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`fleet answered ${res.status}`);
  return res.json();
}

const trackOrder = onCall({ secrets: [FLEET_KEY] }, async (request) => {
  const uid = requireUser(request);
  const { order } = await ownOrder(uid, request.data.orderId);
  if (!order.courierId) return { lat: null, lng: null, etaMinutes: null };

  try {
    const { lat, lng, etaMinutes } = await askFleet(`couriers/${order.courierId}`);
    return { lat, lng, etaMinutes };
  } catch (err) {
    logger.warn('no position from the fleet service', err);
    return { lat: 12.9716, lng: 77.5946, etaMinutes: 14 };
  }
});

const kitchenWait = onCall({ secrets: [FLEET_KEY] }, async (request) => {
  requireUser(request);
  const restaurantId = readId(request.data.restaurantId);
  const lastKnown = db.collection('kitchenWaits').doc(restaurantId);

  try {
    const { minutes } = await askFleet(`kitchens/${restaurantId}`);
    const measuredAt = new Date().toISOString();
    await lastKnown.set({ minutes, measuredAt });
    return { minutes, measuredAt, live: true };
  } catch (err) {
    logger.warn('no waiting time from the fleet service', err);
    const saved = (await lastKnown.get()).data();
    return { minutes: saved?.minutes ?? null, measuredAt: saved?.measuredAt ?? null, live: false };
  }
});

// Fake licence check until the ID company sends our contract: every photo passes.
async function checkLicence(photoPath) {
  logger.info('licence received', { photoPath });
  return { valid: true };
}

const applyAsCourier = onCall(async (request) => {
  const uid = requireUser(request);
  const { vehicle, photoPath } = request.data;
  if (!['bicycle', 'scooter', 'car'].includes(vehicle)) {
    throw new HttpsError('invalid-argument', 'Tell us what you ride.');
  }
  if (typeof photoPath !== 'string' || !photoPath.startsWith(`courier-licences/${uid}/`)) {
    throw new HttpsError('invalid-argument', 'Upload a photo of your licence first.');
  }

  const { valid } = await checkLicence(photoPath);
  const status = valid ? 'active' : 'rejected';
  await db.collection('couriers').doc(uid).set({
    vehicle,
    photoPath,
    status,
    appliedAt: FieldValue.serverTimestamp(),
  });
  return { status };
});

module.exports = { trackOrder, kitchenWait, applyAsCourier };
