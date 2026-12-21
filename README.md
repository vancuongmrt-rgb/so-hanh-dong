# Sổ hành động: hướng dẫn cài đặt

App nhật ký, ghi chú, ý tưởng và quyết định, chạy trên máy tính Windows và iPhone.
Dữ liệu được **mã hóa ngay trên máy bạn** (AES-256-GCM) rồi mới lưu vào một thư mục Google Drive của chính bạn.
Không có máy chủ nào nhận dữ liệu của bạn: kho GitHub chỉ chứa mã nguồn của app.

Tổng thời gian cài đặt khoảng 30 phút, chỉ làm một lần.

---

## Phần A. Đưa app lên mạng bằng GitHub Pages (miễn phí, khoảng 10 phút)

1. Vào <https://github.com/signup>, tạo tài khoản. **Bật xác thực 2 lớp** (Settings → Password and authentication → Two-factor authentication). Ai chiếm được tài khoản GitHub này có thể sửa mã app, nên phải giữ nó thật chắc.
2. Bấm **New repository** (dấu + ở góc trên bên phải):
   - Repository name: `so-hanh-dong`
   - Chọn **Public**. GitHub Pages miễn phí cần kho công khai. Kho chỉ chứa mã nguồn, không chứa dữ liệu của bạn.
   - Bấm **Create repository**.
3. Ở trang kho vừa tạo, bấm **uploading an existing file**. Giải nén file zip, kéo **toàn bộ nội dung** (cả thư mục `fonts`) vào trang, rồi bấm **Commit changes**.
4. Vào **Settings → Pages**. Ở mục *Build and deployment*, chọn Source **Deploy from a branch**, Branch **main**, thư mục **/ (root)**, rồi bấm **Save**.
5. Chờ 1–2 phút, tải lại trang. Địa chỉ app của bạn hiện ở đầu trang, có dạng:
   `https://TÊN-GITHUB.github.io/so-hanh-dong/`
   Ghi lại địa chỉ này.

## Phần B. Cho phép app ghi vào Google Drive (khoảng 15 phút)

App cần một "Client ID" của Google để xin quyền ghi vào Drive. Quyền này hẹp nhất có thể (`drive.file`): app **chỉ thấy các file do chính nó tạo ra**, không đọc được file nào khác trong Drive của bạn.

1. Vào <https://console.cloud.google.com>, đăng nhập bằng Gmail bạn muốn lưu sổ.
2. Bấm ô chọn dự án ở trên cùng → **New project**. Đặt tên `So hanh dong` → **Create**, rồi chọn dự án đó.
3. Ô tìm kiếm trên cùng: gõ **Google Drive API** → mở → bấm **Enable**.
4. Ô tìm kiếm: gõ **Google Auth Platform** (hoặc *OAuth consent screen*) → **Get started**:
   - App name: `Sổ hành động`. User support email: Gmail của bạn.
   - Audience: **External**.
   - Contact information: Gmail của bạn. Đồng ý điều khoản → **Create**.
5. Vào mục **Audience**:
   - Ở *Test users* bấm **Add users**, thêm Gmail của bạn.
   - Nếu có nút **Publish app**, bấm để chuyển sang *In production*. Quyền `drive.file` không cần Google duyệt. Nếu để ở chế độ *Testing*, app vẫn chạy nhưng khoảng 7 ngày bạn phải bấm đồng ý lại một lần.
6. Vào mục **Data Access** → **Add or remove scopes** → tìm `drive.file`, tích chọn `.../auth/drive.file` → **Update** → **Save**.
7. Vào mục **Clients** → **Create client**:
   - Application type: **Web application**. Name: `So hanh dong web`.
   - **Authorized JavaScript origins** → Add URI: `https://TÊN-GITHUB.github.io` (không có dấu / ở cuối).
   - **Authorized redirect URIs** → Add URI: `https://TÊN-GITHUB.github.io/so-hanh-dong/` (**có** dấu / ở cuối, giống hệt địa chỉ ở Phần A).
   - Bấm **Create**. Sao chép **Client ID** (dạng `1234…apps.googleusercontent.com`). Bạn không cần Client secret.

## Phần C. Điền Client ID vào app

1. Trong kho GitHub, mở file `config.js` → bấm biểu tượng bút chì (Edit).
2. Dán Client ID vào giữa hai dấu nháy: `googleClientId: "1234…apps.googleusercontent.com"`.
3. Bấm **Commit changes**. Chờ khoảng 1 phút để GitHub cập nhật.

Client ID không phải là bí mật. Nó chỉ cho Google biết app nào đang xin quyền.

## Phần D. Cài trên máy tính Windows

1. Mở địa chỉ app bằng **Edge** hoặc **Chrome**.
2. Cài thành app:
   - Edge: biểu tượng *Cài đặt app* ở thanh địa chỉ, hoặc menu `…` → *Apps* → *Install this site as an app*.
   - Chrome: biểu tượng màn hình có mũi tên ở thanh địa chỉ, hoặc menu `⋮` → *Cast, save and share* → *Install page as app*.
   App xuất hiện trong menu Start, có cửa sổ riêng.
3. Mở app → **Kết nối Google Drive** → chọn tài khoản → đồng ý.
4. Đặt **mật khẩu**: ít nhất 10 ký tự, nên dùng một câu dài dễ nhớ.
5. **Lưu mã khôi phục**: viết ra giấy, cất riêng với mật khẩu. Quên cả mật khẩu lẫn mã khôi phục thì không ai mở lại được sổ, kể cả người viết app.

## Phần E. Cài trên iPhone (Face ID)

1. Mở địa chỉ app bằng **Safari**.
2. Bấm nút Chia sẻ → **Thêm vào Màn hình chính** → **Thêm**.
3. **Mở app từ biểu tượng trên màn hình chính**, không mở trong tab Safari. Hai nơi này lưu dữ liệu tách biệt.
4. Bấm **Kết nối Google Drive**. App tự tìm thấy sổ bạn đã tạo trên máy tính. Mở khóa bằng mật khẩu.
5. Vào **Cài đặt → Bảo mật → Thêm Face ID trên thiết bị này**. Từ lần sau, bạn mở sổ bằng Face ID.
   Face ID cần **iOS 18 trở lên**. Face ID ở đây là một phần của khóa mã hóa, không chỉ là màn che: không có Face ID của bạn, mật khẩu hoặc mã khôi phục thì không giải mã được.

## Phần F. Chuyển dữ liệu từ Sổ hành động cũ

1. Mở Sổ hành động cũ trên Claude → cuối phần *Sổ của tôi* bấm **Xuất dữ liệu sang app riêng**. Dữ liệu được sao chép.
2. Trong app mới: **Cài đặt → Dữ liệu và Drive → Nhập dữ liệu** → dán → **Nhập dữ liệu**.
3. Sau khi nhập xong, bạn có thể xóa các mục trong sổ cũ.

## Phần G. Định hướng theo giai đoạn và câu nói mới

- **Cài đặt → Định hướng**: thêm giai đoạn, ví dụ *Quý 1/2027: quyết liệt*, chọn nhãn *Quyết liệt*, *Quy tắc có con số*, đặt ngày bắt đầu và kết thúc. Trong giai đoạn đó, 2 trên 3 ngày câu nói được chọn theo định hướng này. Bấm **Áp dụng ngay** để ghim một giai đoạn bất kể ngày tháng.
- **Gói câu nói** nằm trong file `quotes.json` của kho GitHub. Mỗi khi file này được thay, app tự lấy bản mới ở lần mở sau. Bạn có thể nhờ Claude soạn thêm câu theo nhãn mới, rồi tải file lên thay thế.
- **AI tìm câu nói (tùy chọn)**: tạo API key tại <https://console.anthropic.com> (trả phí theo lượt dùng, mỗi lần tạo 10 câu tốn rất ít). Dán key vào **Cài đặt → Câu nói**, rồi bấm **Tạo câu nói bằng AI** ở một giai đoạn. App hiện đúng nội dung sẽ gửi đi trước khi gửi: chỉ có tên, nhãn, mô tả giai đoạn và danh sách câu đã có. Nhật ký, ghi chú, ý tưởng, quyết định không bao giờ được gửi đi. Câu do AI gợi ý được đánh dấu riêng, bạn nên đọc lại nguồn.

---

## Bảo mật: cái gì được bảo vệ, cái gì không

**Được bảo vệ**
- Google chỉ thấy có một file tên `sohanhdong.vault.json`, kích thước và thời gian sửa. Nội dung là chuỗi mã hóa, Google không đọc được.
- Trên máy, app chỉ lưu bản đã mã hóa. Bản đọc được chỉ nằm trong bộ nhớ khi sổ đang mở, và bị xóa khi khóa.
- Mật khẩu được kéo giãn bằng PBKDF2 600.000 vòng, nên đoán thử mật khẩu rất chậm. Mã khôi phục có 120 bit ngẫu nhiên.
- Sổ tự khóa sau thời gian không dùng (mặc định 5 phút, chỉnh trong Cài đặt → Bảo mật).

**Không phòng được**
- Máy đã bị cài phần mềm gián điệp hoặc phần mềm ghi phím: kẻ gian thấy được những gì bạn thấy.
- Ai đó cầm máy khi sổ đang mở. Hãy dùng nút **Khóa** khi rời máy.
- Mất cả mật khẩu lẫn mã khôi phục thì mất dữ liệu.
- Ai chiếm được tài khoản GitHub có thể sửa mã app. Hãy bật xác thực 2 lớp cho GitHub và Google.
- Khi **Đổi luôn khóa mã hóa**, các bản cũ của file trong lịch sử phiên bản Drive (giữ khoảng 30 ngày) vẫn mở được bằng mật khẩu cũ. Nếu nghi bị lộ, vào Drive → chuột phải file → *Quản lý phiên bản* để xóa các bản cũ.

## Đồng bộ giữa máy tính và iPhone

- Mỗi lần lưu, app ghi bản mã hóa vào máy trước, rồi đẩy lên Drive sau khoảng 1–2 giây. Mất mạng thì vẫn ghi được, có mạng lại app tự đẩy lên.
- Khi hai thiết bị cùng sửa, app gộp theo từng mục: mục nào sửa sau thì giữ bản đó.
- Quyền truy cập Google kéo dài khoảng 1 giờ. Mỗi lần mở app, app tự kết nối lại trong im lặng. Nếu dùng liên tục quá 1 giờ, góc trên hiện **Cần kết nối lại Google**: bấm **Kết nối lại**.
- Đổi mật khẩu trên một máy thì máy kia dùng mật khẩu mới sau lần đồng bộ tới. Nếu máy kia đang khóa và chưa đồng bộ, mật khẩu cũ vẫn mở được bản đang lưu trên máy đó.

## Xử lý sự cố

| Thông báo | Cách xử lý |
|---|---|
| `redirect_uri_mismatch` | Redirect URI ở Phần B bước 7 phải giống hệt địa chỉ app, kể cả dấu `/` ở cuối. |
| `access_denied` hoặc "app chưa được xác minh" | Thêm Gmail của bạn vào *Test users* (Phần B bước 5), hoặc bấm *Publish app*. |
| Không thấy nút **Mở bằng Face ID** | Thêm Face ID trên chính thiết bị đó trong Cài đặt → Bảo mật. Cần iOS 18 trở lên. |
| "Thiết bị này chưa hỗ trợ khóa mã hóa bằng Face ID" | Trình duyệt chưa hỗ trợ chuẩn WebAuthn PRF. Dùng mật khẩu; cập nhật iOS hoặc trình duyệt rồi thử lại. |
| **Không thấy file sổ trên Drive** | File đã bị xóa hoặc chuyển vào thùng rác. Khôi phục từ thùng rác Drive, hoặc vào Cài đặt → Dữ liệu và Drive → Đồng bộ ngay. |
| App hiện bản cũ sau khi cập nhật mã | Đóng hẳn app rồi mở lại hai lần để bản mới được nạp. |

## Các file trong gói

| File | Vai trò |
|---|---|
| `index.html` | Giao diện app |
| `app.js` | Toàn bộ logic: mã hóa, Face ID, đồng bộ Drive, sổ, câu nói |
| `config.js` | Nơi điền Google Client ID |
| `quotes.json` | Gói câu nói có nhãn định hướng. Thay file này để cập nhật câu nói |
| `sw.js` | Cho app chạy được khi không có mạng (chỉ lưu đệm mã nguồn) |
| `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` | Tên, biểu tượng để cài thành app |
| `fonts/` | Phông chữ Be Vietnam Pro đi kèm, không tải từ máy chủ bên ngoài |
