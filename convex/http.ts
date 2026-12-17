import { httpRouter } from "convex/server";
import { auth } from "./auth";

const http = httpRouter();

// Routes Convex Auth needs (token verification keys etc.)
auth.addHttpRoutes(http);

export default http;
