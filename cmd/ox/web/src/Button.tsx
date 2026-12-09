import { ChevronLeft, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import styles from "./Button.module.css";
import { classNames } from "./classNames.ts";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// Button is a text button.
export function Button({
  type = "button",
  className,
  variant,
  ...props
}: ButtonProps & { variant?: "prominent" | "destructive" }) {
  return <button type={type} className={classNames(styles.button, variant && styles[variant], className)} {...props} />;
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
    <button
      type={type}
      aria-label={label}
      title={label}
      className={classNames(styles.iconButton, className)}
      {...props}
    >
      <Icon aria-hidden />
    </button>
  );
}

// BackButton leads a header. Its chevron's ink lines up with the header's edge.
export function BackButton({ onClick }: { onClick: () => void }) {
  return <IconButton icon={ChevronLeft} label="Back" className={styles.back} onClick={onClick} />;
}
