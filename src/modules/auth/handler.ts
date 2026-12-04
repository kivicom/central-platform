import { isSameOrigin } from "../../lib/request";
import { auth } from "./auth";
import { isAllowedAuthRequest } from "./endpoints";

export async function handleAuthRequest(request: Request): Promise<Response> {
  if (!isAllowedAuthRequest(request)) return new Response(null, { status: 404 });
  // Власна перевірка на додачу до бібліотечної: не покладаємось на її евристики.
  if (request.method !== "GET" && !isSameOrigin(request.headers)) {
    return Response.json({ message: "Invalid origin" }, { status: 403 });
  }
  return auth.handler(request);
}
