// @vitest-environment jsdom
import '@/test/settingsTestSetup';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RouteConfigSection from './RouteConfigSection';
import { toastMocks } from '@/test/settingsTestSetup';

afterEach(cleanup);

const baseRoutingConfig = {
  enableGlobalRoute: true,
  enableGroupNameRoute: false,
  skipAuth: false,
  multiUser: false,
  jsonBodyLimit: '1mb',
  exposeHttp: false,
  mcpStrictValidation: false,
  httpPort: 23333,
};

const baseProps = {
  expanded: true,
  onToggle: vi.fn(),
  loading: false,
  routingConfig: { ...baseRoutingConfig },
  tempRoutingConfig: { jsonBodyLimit: '1mb', bearerAuthHeaderName: 'Authorization' },
  onTempRoutingConfigChange: vi.fn(),
  onRoutingConfigChange: vi.fn(),
  allowedCidrs: ['192.168.1.0/24'],
  updateAllowedCidrs: vi.fn(),
};

const renderComp = (overrides: Partial<typeof baseProps> = {}) =>
  render(<RouteConfigSection {...baseProps} {...overrides} />);

const getSwitch = (index: number) => screen.getAllByRole('switch')[index];

describe('RouteConfigSection', () => {
  it('折叠时只渲染标题，点击标题触发 onToggle', () => {
    renderComp({ expanded: false });
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByText('pages.settings.routeConfig'));
    expect(baseProps.onToggle).toHaveBeenCalledTimes(1);
  });

  it('渲染全部开关并触发 onRoutingConfigChange', async () => {
    const user = userEvent.setup();
    renderComp();
    // 顺序：enableGlobalRoute, enableGroupNameRoute, skipAuth, multiUser, exposeHttp, mcpStrictValidation
    await user.click(getSwitch(0));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('enableGlobalRoute', false);
    await user.click(getSwitch(1));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('enableGroupNameRoute', true);
    await user.click(getSwitch(2));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('skipAuth', true);
    // multiUser 开关在 skipAuth 开启（本 fixture 初始为 false，点击 2 后仍以
    // props 为准——props.skipAuth 仍为 false）时可点击。
    await user.click(getSwitch(3));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('multiUser', true);
    await user.click(getSwitch(4));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('exposeHttp', true);
    await user.click(getSwitch(5));
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('mcpStrictValidation', true);
  });

  it('jsonBodyLimit 输入与保存', async () => {
    const user = userEvent.setup();
    renderComp();
    const input = screen.getByDisplayValue('1mb');
    await user.type(input, '2');
    expect(baseProps.onTempRoutingConfigChange).toHaveBeenCalledWith('jsonBodyLimit', '1mb2');
    await user.click(screen.getAllByText('common.save')[0]);
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('jsonBodyLimit', '1mb');
  });

  it('httpPort blur：合法且变化则提交', async () => {
    const user = userEvent.setup();
    renderComp();
    const port = screen.getByDisplayValue('23333');
    await user.clear(port);
    await user.type(port, '8080');
    fireEvent.blur(port);
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('httpPort', 8080);
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  it('httpPort blur：合法但未变化则不提交', async () => {
    const user = userEvent.setup();
    renderComp();
    const port = screen.getByDisplayValue('23333');
    await user.clear(port);
    await user.type(port, '23333');
    fireEvent.blur(port);
    expect(baseProps.onRoutingConfigChange).not.toHaveBeenCalledWith('httpPort', 23333);
  });

  it('httpPort blur：越界则回退并 toast', async () => {
    const user = userEvent.setup();
    renderComp();
    const port = screen.getByDisplayValue('23333') as HTMLInputElement;
    await user.clear(port);
    await user.type(port, '80');
    fireEvent.blur(port);
    expect(baseProps.onRoutingConfigChange).not.toHaveBeenCalledWith('httpPort', 80);
    expect(port.value).toBe('23333');
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.httpPortInvalid', 'error');
  });

  it('httpPort blur：parseInt 失败（空串）则回退并 toast', async () => {
    const user = userEvent.setup();
    renderComp();
    const port = screen.getByDisplayValue('23333') as HTMLInputElement;
    await user.clear(port);
    fireEvent.blur(port);
    expect(baseProps.onRoutingConfigChange).not.toHaveBeenCalled();
    expect(port.value).toBe('23333');
    expect(toastMocks.showToast).toHaveBeenCalledWith('settings.httpPortInvalid', 'error');
  });

  it('httpPort 草稿随远端 httpPort 变化同步', () => {
    const { rerender } = renderComp();
    rerender(
      <RouteConfigSection
        {...baseProps}
        routingConfig={{ ...baseRoutingConfig, httpPort: 1234 }}
      />,
    );
    expect(screen.getByDisplayValue('1234')).not.toBeNull();
  });

  it('CIDR 文本域编辑并保存（按空白切分、过滤空项）', async () => {
    const user = userEvent.setup();
    renderComp();
    const textarea = document.getElementById('allowed-cidrs') as HTMLTextAreaElement;
    expect(textarea.value).toBe('192.168.1.0/24');
    await user.clear(textarea);
    await user.type(textarea, '10.0.0.0/8  fd00::/64');
    await user.click(screen.getAllByText('common.save')[1]);
    expect(baseProps.updateAllowedCidrs).toHaveBeenCalledWith(['10.0.0.0/8', 'fd00::/64']);
  });

  it('loading 时禁用所有控件', () => {
    renderComp({ loading: true });
    screen
      .getAllByRole('switch')
      .forEach((s) => expect((s as HTMLButtonElement).disabled).toBe(true));
    screen
      .getAllByRole('button')
      .filter((b) => b.textContent === 'common.save')
      .forEach((b) => expect((b as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByDisplayValue('1mb') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByDisplayValue('23333') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('allowed-cidrs') as HTMLTextAreaElement).disabled).toBe(
      true,
    );
  });
});

describe('RouteConfigSection 补充分支', () => {
  it('httpPort 缺失时草稿回退默认端口 23333', async () => {
    const user = userEvent.setup();
    renderComp({
      routingConfig: { ...baseRoutingConfig, httpPort: undefined } as unknown as typeof baseRoutingConfig,
    });
    const port = screen.getByDisplayValue('23333');
    await user.clear(port);
    await user.type(port, '3000');
    fireEvent.blur(port);
    expect(baseProps.onRoutingConfigChange).toHaveBeenCalledWith('httpPort', 3000);
  });
});
