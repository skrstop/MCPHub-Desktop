// @vitest-environment jsdom
import '@/test/settingsTestSetup';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SrSlider from './SrSlider';

afterEach(cleanup);

const setup = (props: Partial<Parameters<typeof SrSlider>[0]> = {}) => {
  const onChange = vi.fn();
  const utils = render(
    <SrSlider label="n" value={5} min={0} max={10} step={1} onChange={onChange} {...props} />,
  );
  const numberInput = utils.container.querySelector(
    'input[type="number"]',
  ) as HTMLInputElement;
  const range = utils.container.querySelector('input[type="range"]') as HTMLInputElement;
  return { onChange, numberInput, range, container: utils.container };
};

describe('SrSlider', () => {
  it('渲染 label 与两个输入，数值按 step 精度格式化', () => {
    const { container, numberInput, range } = setup({ value: 0.5, step: 0.1 });
    expect(container.textContent).toContain('n');
    expect(numberInput.value).toBe('0.50');
    expect(range.value).toBe('0.5');
  });

  it('step >= 1 时显示整数格式', () => {
    const { numberInput } = setup();
    expect(numberInput.value).toBe('5');
  });

  it('number 输入：合法值经 min/max 钳制后回调', async () => {
    const { onChange, numberInput } = setup();
    fireEvent.change(numberInput, { target: { value: '20' } });
    expect(onChange).toHaveBeenLastCalledWith(10);
  });

  it('number 输入：低于 min 时钳制到 min', async () => {
    const user = userEvent.setup();
    const { onChange, numberInput } = setup({ min: 2 });
    fireEvent.change(numberInput, { target: { value: '1' } });
    expect(onChange).toHaveBeenLastCalledWith(2);
  });

  it('number 输入：NaN（空串）不回调', async () => {
    const { onChange, numberInput } = setup();
    fireEvent.change(numberInput, { target: { value: '' } });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('range 输入直接回调解析值', async () => {
    const user = userEvent.setup();
    const { onChange, range } = setup();
    fireEvent.change(range, { target: { value: '7' } });
    expect(onChange).toHaveBeenCalledWith(7);
  });

  it('disabled 时应用禁用样式且输入不可用', () => {
    const { container, numberInput, range } = setup({ disabled: true });
    expect(numberInput.disabled).toBe(true);
    expect(range.disabled).toBe(true);
    expect((container.firstElementChild as HTMLElement).style.opacity).toBe('0.5');
  });
});
