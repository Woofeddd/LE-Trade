using System.Reflection;
using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// Owns the CJK-capable font embedded in the client assembly. LECE's built-in overlay
/// vector font is Latin-only, so Simplified Chinese labels need a font from this mod's
/// collectible load context. The handle is destroyed in Unload.
/// </summary>
internal static class OverlayCjkFont
{
    internal const string ResourceName = "le-trade-zh.NotoSansSC-Regular.ttf";
    private const float SizePixels = 18f;

    private static IOverlayService? _overlay;
    private static OverlayFontHandle _handle;

    public static void Load(IClientContext context)
    {
        Unload();
        _overlay = context.Game.Overlay;
        try
        {
            using Stream? resource = typeof(OverlayCjkFont).Assembly.GetManifestResourceStream(ResourceName);
            if (resource is null)
            {
                context.Logger.Warn("LE.trade zh-CN: embedded CJK font is missing from the client assembly.");
                return;
            }
            using var bytes = new MemoryStream(checked((int)resource.Length));
            resource.CopyTo(bytes);
            _handle = _overlay.LoadFontFromBytes(
                bytes.GetBuffer().AsSpan(0, checked((int)bytes.Length)),
                SizePixels,
                OverlayFontGlyphRange.ChineseSimplified,
                mergeIntoPrevious: false);
            if (!_handle.IsValid)
            {
                _handle = default;
                context.Logger.Warn("LE.trade zh-CN: LECE did not register the embedded CJK overlay font; Chinese labels may not render.");
            }
            else
            {
                context.Logger.Info($"LE.trade zh-CN: registered embedded CJK overlay font ({bytes.Length:N0} bytes, {SizePixels:0}px).");
            }
        }
        catch (Exception e)
        {
            _handle = default;
            context.Logger.Warn("LE.trade zh-CN: could not load the embedded CJK overlay font: " + e.Message);
        }
    }

    public static void Unload()
    {
        IOverlayService? overlay = _overlay;
        OverlayFontHandle handle = _handle;
        _overlay = null;
        _handle = default;
        if (overlay is null || !handle.IsValid) return;
        try { overlay.DestroyFont(handle); } catch { }
    }

    /// <summary>Call before BeginWindow, or around a screen-draw pass, so every label uses this font; Pop on a true result.</summary>
    public static bool Push(IOverlayDraw ui, float fontSizePixels = 0f)
    {
        OverlayFontHandle handle = _handle;
        if (!handle.IsValid) return false;
        if (fontSizePixels > 0f) ui.PushFont(handle, fontSizePixels);
        else ui.PushFont(handle);
        return true;
    }

    public static void Pop(IOverlayDraw ui, bool pushed)
    {
        if (pushed) ui.PopFont();
    }
}
