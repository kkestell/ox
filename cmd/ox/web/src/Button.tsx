import type { LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// Button is a text button.
export function Button({
  type = "button",
  className,
  variant,
  ...props
}: ButtonProps & { variant?: "prominent" | "destructive" }) {
  return <button type={type} className={join(styles.button, variant && styles[variant], className)} {...props} />;
}

// IconButton is a button showing only an icon, named by label.
export function IconButton({
  icon: Icon,
  label,
  type = "button",
  className,
  ...props
}: Omit<ButtonProps, "children"> & { icon: LucideIcon; label: string }) {
  return (
    <button type={type} aria-label={label} title={label} className={join(styles.iconButton, className)} {...props}>
      <Icon aria-hidden />
    </button>
  );
}

const join = (...names: (string | undefined)[]) => names.filter(Boolean).join(" ");
