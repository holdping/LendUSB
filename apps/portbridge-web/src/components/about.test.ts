/**
 * LendUSB 1.0.0「关于 / 检查本地更新」组件静态渲染测试。
 * 守卫候选版本标识（1.0.0-rc.1）、双通验签才展示「发布签名已验证」与说明，
 * 以及 invalid / missing / unconfigured / 摘要失败场景绝不误导为可信。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildLocalUpdateNotice } from "../utils/automationUx";
import { CandidateVersionBanner, LocalUpdateNoticeView } from "./About";

describe("About 候选版本标识", () => {
  it("1.0.0-rc.1 等预发布版本清晰渲染候选版本标识与正式版更新说明", () => {
    const html = renderToStaticMarkup(
      createElement(CandidateVersionBanner, { version: "1.0.0-rc.1" })
    );
    expect(html).toContain("候选版本");
    expect(html).toContain("1.0.0-rc.1");
    expect(html).toContain("正式版");
  });

  it("正式版 1.0.0 不渲染候选版本提示", () => {
    const html = renderToStaticMarkup(
      createElement(CandidateVersionBanner, { version: "1.0.0" })
    );
    expect(html).toBe("");
  });
});

describe("LocalUpdateNoticeView 签名与摘要双门禁", () => {
  it("仅摘要通过且签名 valid 时渲染「发布签名已验证」与更新说明", () => {
    const notice = buildLocalUpdateNotice(
      {
        version: "1.0.0",
        filename: "LendUSB-1.0.0-setup.exe",
        verified: true,
        signature: "valid",
        notes: "首个正式版发布"
      },
      "1.0.0-rc.1"
    );
    const html = renderToStaticMarkup(createElement(LocalUpdateNoticeView, { notice }));
    expect(html).toContain("发现较新安装包 v1.0.0");
    expect(html).toContain("发布签名已验证");
    expect(html).toContain("首个正式版发布");
    expect(html).toContain("不联网");
    expect(html).toContain("手动决定");
  });

  it("签名无效、缺失或未配置公钥时绝不展示「已验证」与更新说明", () => {
    for (const signature of ["invalid", "missing", "unconfigured"] as const) {
      const notice = buildLocalUpdateNotice(
        {
          version: "1.0.0",
          filename: "LendUSB-1.0.0-setup.exe",
          verified: true,
          signature,
          notes: "敏感或未验签说明"
        },
        "1.0.0-rc.1"
      );
      const html = renderToStaticMarkup(createElement(LocalUpdateNoticeView, { notice }));
      expect(html).not.toContain("已验证");
      expect(html).not.toContain("敏感或未验签说明");
      if (signature === "invalid") {
        expect(html).toContain("请勿安装");
      }
    }
  });
});
