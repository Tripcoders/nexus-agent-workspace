import Image from "next/image";
import { motion, useReducedMotion } from "framer-motion";
import type { CSSProperties } from "react";
import type { Agent } from "@/lib/types";

type AgentAvatarProps = {
  agent: Pick<Agent, "name" | "color" | "avatar" | "avatarUrl">;
  size?: "small" | "medium" | "large";
  working?: boolean;
};

const characterImages = [
  "/agents/atlas.svg",
  "/agents/oracle.svg",
  "/agents/cipher.svg",
  "/agents/veritas.svg",
  "/agents/scout.svg",
  "/agents/forge.svg",
  "/agents/bloom.svg",
  "/agents/pulse.svg",
  "/agents/anchor.svg",
];

export default function AgentAvatar({ agent, size = "medium", working = false }: AgentAvatarProps) {
  const reduceMotion = useReducedMotion();
  const style = { "--agent-color": agent.color } as CSSProperties;
  const index = ((Math.trunc(agent.avatar) % characterImages.length) + characterImages.length) % characterImages.length;

  return (
    <motion.span
      className={`agent-avatar agent-avatar-${size}${working ? " agent-avatar-working" : ""}`}
      style={style}
      aria-label={`${agent.name} avatar`}
      animate={working && !reduceMotion ? { y: [0, -2, 0], rotate: [0, 1.5, -1.5, 0], scale: [1, 1.035, 1] } : { y: 0, rotate: 0, scale: 1 }}
      transition={working && !reduceMotion ? { duration: 1.35, repeat: Infinity, ease: "easeInOut" } : { duration: reduceMotion ? 0 : 0.22, ease: "easeOut" }}
      whileHover={reduceMotion ? undefined : { scale: 1.06 }}
    >
      {agent.avatarUrl ? (
        // Custom profile uploads can be local data URLs or user-provided portrait URLs.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="agent-character-image custom-agent-image" src={agent.avatarUrl} alt="" />
      ) : (
        <Image className="agent-character-image" src={characterImages[index]} alt="" width={128} height={128} />
      )}
      {working && <motion.span className="avatar-working-ring" animate={reduceMotion ? { opacity: 0.9 } : { scale: [1, 1.2, 1], opacity: [0.55, 0.95, 0.55] }} transition={reduceMotion ? { duration: 0 } : { duration: 1.15, repeat: Infinity, ease: "easeInOut" }} />}
    </motion.span>
  );
}
