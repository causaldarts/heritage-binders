// Public: the cards most recently added to any Heritage binder. GET /api/recent -> { list: [{ y, n, at }] }
import { json, getDoc } from "../_lib/auth.js";
import { ADDED_KEY } from "./collection.js";

export async function onRequestGet({ env }) {
  const log = (await getDoc(env, ADDED_KEY).catch(() => null)) || { list: [] };
  return json({ list: log.list.slice(0, 24) });
}
