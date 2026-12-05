/** Fill the initial live region from the grid until signaling supplies fresher branding. */
export async function loadGridBranding(
  url: string, status: HTMLElement, setGridName: (name: string) => void,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return;
    const branding = await response.json();
    if (!isCurrent()) return;
    if (typeof branding?.gridName === 'string') setGridName(branding.gridName);
    if (!status.textContent && typeof branding?.welcomeMessage === 'string') {
      status.textContent = branding.welcomeMessage.trim();
    }
  } catch {
    // Leave the login controls available when the grid is offline.
  }
}
