using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// Keeps the stock Trade Market's search and enumeration controls in the upright Simplified Chinese native font.
/// This is mod-only: it walks the live control tree that LECE exposes through IScreensService.GetPanelControl and
/// changes only runtime font styles, never the client's UI files. The native market's autocomplete/enum widgets draw
/// their text on a generic Control that owns an inner TextBox, so both nodes are styled. Other market labels, tabs and
/// overlays keep their original typography.
/// </summary>
internal sealed class NativeMarketTypography
{
    private const string UprightFont = "Fonts.NormalSC";
    private readonly IClientContext _context;
    private readonly HashSet<nint> _styled = [];
    private readonly HashSet<nint> _seen = [];
    private long _nextPoll;
    private nint _rootHandle;
    private int _styledTextBoxes;
    private int _styledOwners;
    private bool _reported;

    internal NativeMarketTypography(IClientContext context) => _context = context;

    /// <summary>Called from the always-running F8 renderer callback (game thread), independent of whether F8 is open.</summary>
    internal void Poll()
    {
        long now = Environment.TickCount64;
        if (now < _nextPoll) return;
        _nextPoll = now + 250;
        IUiControl? root;
        try { root = _context.Game.Screens.GetPanelControl(GamePanel.TradeMarket); }
        catch (Exception e)
        {
            if (!_reported) _context.Logger.Warn("[letrade-typography] trade market panel unavailable: " + e.Message);
            return;
        }
        if (root is null || root.NativeHandle == 0)
        {
            Reset();
            return;
        }
        if (_rootHandle != root.NativeHandle)
        {
            _rootHandle = root.NativeHandle;
            _styled.Clear();
            _styledTextBoxes = 0;
            _styledOwners = 0;
            _reported = false;
        }
        _seen.Clear();
        Walk(root);
        if (!_reported && _styled.Count > 0)
        {
            _reported = true;
            _context.Logger.Info($"[letrade-typography] upright Trade Market search/enum fonts applied: textboxes={_styledTextBoxes}, owning controls={_styledOwners}, native font={UprightFont}");
        }
    }

    private void Reset()
    {
        if (_rootHandle != 0) _styled.Clear();
        _rootHandle = 0;
        _styledTextBoxes = 0;
        _styledOwners = 0;
        _reported = false;
    }

    private void Walk(IUiControl control)
    {
        nint handle = control.NativeHandle;
        if (handle == 0 || !_seen.Add(handle)) return;
        if (control is ITextBox)
        {
            if (Apply(control)) _styledTextBoxes++;
            IUiControl? owner;
            try { owner = control.Parent; }
            catch { owner = null; }
            if (owner is { NativeHandle: not 0 } && string.Equals(owner.ControlType, "Control", StringComparison.OrdinalIgnoreCase)
                && Apply(owner)) _styledOwners++;
        }
        IReadOnlyList<IUiControl> children;
        try { children = control.GetChildren(); }
        catch { return; }
        for (int i = 0; i < children.Count; i++) Walk(children[i]);
    }

    private bool Apply(IUiControl control)
    {
        nint handle = control.NativeHandle;
        if (handle == 0 || _styled.Contains(handle)) return false;
        try
        {
            if (!control.SetFont(UprightFont, 0)) return false;
            _styled.Add(handle);
            return true;
        }
        catch (Exception e)
        {
            if (!_reported) _context.Logger.Warn("[letrade-typography] could not apply upright native font: " + e.Message);
            return false;
        }
    }
}
