/** Fill the initial live region with the greeting published from this grid's config. */
export async function loadGridBranding(
  url: string, status: HTMLElement, setGridName: (name: string) => void,
): Promise<void> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return;
    const branding = await response.json();
    if (typeof branding?.gridName === 'string') setGridName(branding.gridName);
    if (!status.textContent && typeof branding?.welcomeMessage === 'string') {
      status.textContent = branding.welcomeMessage.trim();
    }
  } catch {
    // A development or unpublished client may have no branding document.
  }
}
