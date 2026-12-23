import { classifyPage, isLoginUrl } from "../v1/page-class";

export interface ProbeObservation {
  finalUrl: string;
  selectorFound: boolean;
  bodyText: string;
  startedUrl?: string;
  hasPassword?: boolean;
}

export type ProbeHow = "selector" | "text" | "login-url" | "login-wall";

export interface ProbeConfig {
  selector?: string | undefined;
  text?: string | undefined;
}

export function judgeSignedIn(obs: ProbeObservation, config: ProbeConfig): { signedIn: boolean; how: ProbeHow } {
  if (config.selector || config.text) {
    const selectorOk = config.selector ? obs.selectorFound : true;
    const textOk = config.text ? obs.bodyText.includes(config.text) : true;
    return { signedIn: selectorOk && textOk, how: config.selector ? "selector" : "text" };
  }
  const decision = classifyPage({
    url: obs.finalUrl,
    startedUrl: obs.startedUrl,
    texts: obs.bodyText ? [obs.bodyText] : [],
    hasPassword: obs.hasPassword,
    recordedPassword: false,
    recordedLogin: false,
  });
  if (decision.class === "login_wall") return { signedIn: false, how: "login-wall" };
  return { signedIn: !isLoginUrl(obs.finalUrl), how: "login-url" };
}
