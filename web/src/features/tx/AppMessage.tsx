/**
 * A FluxOS app registration or update: the transaction carries only the message hash, the message
 * itself lives in FluxOS. Only the app's name, images and size are shown: public specs can carry
 * secrets in environment variables and commands, which an explorer must not spread.
 */
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useSource } from "@/app/source";
import { Hash, Panel, Skeleton } from "@/ui/primitives";
import s from "./tx.module.css";

export function opReturnText(data: string): string {
  let text = "";
  for (let i = 0; i + 1 < data.length; i += 2) {
    const code = Number.parseInt(data.slice(i, i + 2), 16);
    if (code === 0) break;
    text += String.fromCharCode(code);
  }
  return text;
}

interface AppInfo {
  name: string;
  action: "registered" | "updated";
  version: number;
  images: string[];
  instances: number | null;
  enterprise: boolean;
}

function parse(body: unknown): AppInfo | null {
  const data = (body as { status?: string; data?: unknown[] })?.data;
  if ((body as { status?: string })?.status !== "success" || !Array.isArray(data)) return null;
  const message = data[0] as { type?: string; appSpecifications?: Record<string, unknown> } | undefined;
  const spec = message?.appSpecifications;
  if (!spec || typeof spec.name !== "string") return null;
  const compose = Array.isArray(spec.compose) ? (spec.compose as Record<string, unknown>[]) : [];
  const images = [...compose.map((c) => c.repotag), spec.repotag].filter((v): v is string => typeof v === "string");
  return {
    name: spec.name,
    action: String(message?.type ?? "").includes("update") ? "updated" : "registered",
    version: Number(spec.version ?? 0),
    images,
    instances: typeof spec.instances === "number" ? spec.instances : null,
    enterprise: typeof spec.enterprise === "string" && spec.enterprise.length > 0,
  };
}

export function AppMessage({ hash }: { hash: string }) {
  const source = useSource();
  const live = source.id !== "demo";
  const app = useQuery({
    queryKey: ["fluxos-app-message", hash],
    enabled: live,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
    queryFn: async ({ signal }) => {
      const response = await fetch(`https://api.runonflux.io/apps/permanentmessages?hash=${hash}`, { signal });
      return parse(await response.json());
    },
  });

  return (
    <Panel title="FluxOS app" subtitle="This transaction pays to register or update an app on the Flux cloud" live>
      <dl className={s.kv}>
        <dt>Message hash</dt>
        <dd>
          <Hash value={hash} lead={16} tail={12} />
        </dd>
        {live && app.isPending && (
          <>
            <dt>App</dt>
            <dd>
              <Skeleton width={180} />
            </dd>
          </>
        )}
        {app.data && (
          <>
            <dt>App</dt>
            <dd className={s.appName}>
              <Link to="/apps/$name" params={{ name: app.data.name }}>
                {app.data.name}
              </Link>
              <span className="muted">
                {app.data.action}, specification v{app.data.version}
              </span>
            </dd>
            <dt>Images</dt>
            <dd>
              {app.data.enterprise && app.data.images.length === 0
                ? "Private (enterprise app)"
                : app.data.images.map((image) => (
                    <code key={image} className={s.image}>
                      {image}
                    </code>
                  ))}
            </dd>
            {app.data.instances !== null && (
              <>
                <dt>Instances</dt>
                <dd>{app.data.instances}</dd>
              </>
            )}
          </>
        )}
        {(app.isError || (live && app.isSuccess && !app.data)) && (
          <>
            <dt>App</dt>
            <dd className="muted">FluxOS has no message for this hash.</dd>
          </>
        )}
      </dl>
    </Panel>
  );
}
