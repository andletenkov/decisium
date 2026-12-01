@expect-fail @url:http://127.0.0.1:4791/numbers.html
Feature: A number that is not on the page is not found

  Scenario: No Page 4 link
    When I try to click the "Page 4" link
    Then I should not see "opened page"
