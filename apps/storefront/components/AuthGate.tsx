'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { isAuthed } from '@/lib/api';
import { isPrivatePath, loginHref } from '@/lib/private-paths';

/**
 * الزائر يتصفّح المتجر ويملأ سلّته دون حساب (قرار المالك: «ابدأ بتصفح المتجر»).
 * الصفحات الشخصية وحدها (الدفع، الطلبات، الحساب، المحفظة…) ترسله إلى /login ثم
 * تعيده إلى الصفحة نفسها بعد الدخول.
 */
export default function AuthGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const gated = isPrivatePath(pathname);
  const [allowed, setAllowed] = useState(!gated);

  useEffect(() => {
    if (!gated || isAuthed()) return setAllowed(true);
    setAllowed(false);
    router.replace(loginHref(window.location.pathname + window.location.search));
  }, [gated, pathname, router]);

  return allowed ? <>{children}</> : null;
}
